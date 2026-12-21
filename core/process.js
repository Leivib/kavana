// The whole chain for pen data, used by the server (/api/ingest, /api/reprocess)
// and by the app for an instant preview:
//   pen items -> fix clocks -> merge close sessions -> decode -> detect -> place marks -> metrics
import { decodeChunks, b64ToBytes } from './format.js';
import { detect, mergeParams, DEFAULT_PARAMS } from './detect.js';
import { fixClock, mergeSessions, guessTefillah, localDate } from './sessions.js';
import { estimatePosition } from './position.js';
import { sessionMetrics } from './score.js';
import { DEFAULT_START } from './siddur.js';

/** start point setting, whatever capitalization the app saved it with */
function startPointOf(sp, tefillah) {
  if (!sp) return null;
  const k = Object.keys(sp).find((x) => x.toLowerCase() === tefillah.toLowerCase());
  return k ? sp[k] : null;
}

/** item: {meta, chunksB64:[...]} or {meta, chunks:[Uint8Array]} */
function itemChunks(item) {
  if (item.chunks) return item.chunks.map((c) => (c instanceof Uint8Array ? c : new Uint8Array(c)));
  return (item.chunksB64 || []).map(b64ToBytes);
}

/**
 * items: [{meta, chunksB64, hello, phoneNowMs}]  (hello/phoneNowMs = the sync it came from)
 * settings: {params, startPoints, timeline, tz, lat, lon}
 * returns { sessions: [...], dropped: [...], unknownTime: [...] }
 */
export function processPenItems(items, settings = {}) {
  const params = mergeParams(DEFAULT_PARAMS, settings.params);
  const parts = [];
  const unknownTime = [];
  for (const it of items) {
    const meta = it.meta;
    const decoded = decodeChunks(itemChunks(it), { sum: meta.sum || 1 });
    const clock = fixClock(meta, it.hello, it.phoneNowMs);
    const key = `${meta.boot}:${meta.sid}`;
    if (clock.timeUnknown) { unknownTime.push({ key, meta, decoded }); continue; }
    const t0ms = meta.t0 * 1000 + clock.offsetMs;
    // active part of this recording (first to last movement)
    let a = -1, b = -1;
    decoded.seconds.forEach((s, i) => { if (!s.still) { if (a < 0) a = i; b = i; } });
    if (a < 0) continue; // nothing but stillness
    const firstMs = meta.why === 'auto' && meta.first ? Math.min(t0ms, meta.first * 1000 + clock.offsetMs) : t0ms + a * 1000;
    parts.push({ key, meta, decoded, t0ms, startMs: firstMs, endMs: t0ms + (b + 1) * 1000 });
  }

  const groups = mergeSessions(parts, { gapMin: 10, minMin: 0 });
  const sessions = [], dropped = [];
  for (const g of groups) {
    const s = buildSession(g, params, settings);
    if (s.endMs - s.startMs < 2 * 60000) dropped.push(s); else sessions.push(s);
  }
  return { sessions, dropped, unknownTime: unknownTime.map((u) => ({ key: u.key, seconds: u.decoded.durationSec })) };
}

/** Join the parts of a merged group into one timeline and analyse it. */
function buildSession(g, params, settings) {
  const base = Math.min(...g.parts.map((p) => p.t0ms));
  const seconds = [];
  const events = [];
  for (const p of g.parts.sort((x, y) => x.t0ms - y.t0ms)) {
    const off = Math.round((p.t0ms - base) / 1000);
    while (seconds.length < off) seconds.push({ i: seconds.length, still: true, e: 0, pk: 0, gap: true });
    p.decoded.seconds.forEach((s, k) => { seconds[off + k] = { ...s, i: off + k }; });
    for (const e of p.decoded.events) events.push({ ...e, t: e.t + off });
  }
  for (let i = 0; i < seconds.length; i++) if (!seconds[i]) seconds[i] = { i, still: true, e: 0, pk: 0, gap: true };
  const stillRuns = [];
  let rs = null;
  for (const s of seconds) {
    if (s.still && rs === null) rs = s.i;
    if (!s.still && rs !== null) { stillRuns.push({ i0: rs, i1: s.i }); rs = null; }
  }
  if (rs !== null) stillRuns.push({ i0: rs, i1: seconds.length });
  const gyro = g.parts.every((p) => p.meta.gyro !== 0);
  const decoded = { seconds, events: events.sort((a, b) => a.t - b.t), stillRuns, durationSec: seconds.length, gyro };
  const det = detect(decoded, params);

  const W = det.window.start;
  const startMs = Math.min(base + W * 1000, ...g.parts.map((p) => p.startMs));
  const endMs = base + det.window.end * 1000;
  const tefillah = guessTefillah(startMs, settings);
  const metrics = sessionMetrics(det);
  const rel = (t) => t - W;
  const posInput = {
    tefillah,
    startPoint: startPointOf(settings.startPoints, tefillah) || DEFAULT_START[tefillah],
    dateMs: startMs, tz: settings.tz,
    duration: det.window.end - W,
    lineReturns: det.lineReturns.map(rel),
    stills: stillRuns.filter((r) => r.i1 - r.i0 >= 5 && r.i0 >= W && r.i1 <= det.window.end).map((r) => ({ t0: rel(r.i0), t1: rel(r.i1) })),
    drifts: det.drifts.map((d) => ({ t0: rel(d.t0), t1: rel(d.t1) })),
    timeline: settings.timeline,
  };
  const marks = det.marks.map((t) => ({
    tSec: rel(t), tMs: base + t * 1000,
    position: estimatePosition({ ...posInput, markSec: rel(t) }),
  }));
  const drifts = det.drifts.map((d) => ({
    t0: rel(d.t0), t1: rel(d.t1),
    position: estimatePosition({ ...posInput, markSec: rel((d.t0 + d.t1) / 2) }),
  }));
  // carried around rather than davening? (auto-start can trigger while walking)
  // Only flags a recording with almost no line returns. (Sweeps both ways did NOT separate
  // pointing from carrying on the real pen; a better check needs a real "carried" recording.)
  const suspect = det.gyro && metrics.minutes >= 2 && !det.marks.length &&
    det.lineReturns.length < metrics.minutes * 0.5
    ? 'This looks more like the pen being carried than pointing along lines.' : null;
  return {
    penKeys: g.parts.map((p) => p.key),
    suspect,
    // the pen skipped some data (per-minute limit, or low on space): say so in the app
    // capped = line sweeps or button presses that did not fit (a real loss). Pen 1.0.0 also counted
    // weak jolts there, which is normal, so its count does not mean anything was lost.
    storageLimited: g.parts.some((p) => p.meta.low || p.meta.full) ||
      ((det.raw.capped || 0) > 0 && g.parts.some((p) => p.meta.fw && p.meta.fw !== '1.0.0')),
    // what the mark placement used (minus tefillah/startPoint/timeline/markSec), so a
    // changed tefillah or new timeline can re-place marks without re-decoding
    posInput: { baseMs: base + W * 1000, duration: posInput.duration, lineReturns: posInput.lineReturns, stills: posInput.stills, drifts: posInput.drifts, dateMs: posInput.dateMs, tz: posInput.tz },
    startMs, endMs, tefillah,
    date: localDate(startMs, settings.tz),
    metrics,
    marks,
    drifts,
    minutes: det.minutes.map((m) => ({ ...m, t: rel(m.t) })),
    lineReturns: det.lineReturns.map(rel),
    raw: det.raw,
    params: det.params,
    gyro: det.gyro,
  };
}
