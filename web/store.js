// App state: the last /api/state from the server (cached on the phone), plus helpers the
// screens use. In demo mode (?demo=1) the state comes from demo.js, nothing is sent to
// the server and nothing is written to phone storage.
import { api, configured } from './api.js';
import * as db from './db.js';
import * as core from './core.js';
import { dayKey, TEFILLOS, ok } from './ui.js';

export const store = {
  demo: false,
  state: { sessions: [], marks: [], words: [], checkins: [], settings: {}, calibration: null },
  loadedMs: 0,
  error: '',
  lastSync: null, // {sessionIds, summaries, offline, saved}
  demoPen: null,
};

const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const changed = () => { metricCache.clear(); for (const l of listeners) l(); };

// ---------- normalizing what the server sends ----------
function normTef(t) {
  const s = String(t || '').toLowerCase();
  if (s.startsWith('shach') || s.startsWith('shac')) return 'shacharis';
  if (s.startsWith('minch')) return 'mincha';
  if (s.startsWith('maar') || s.startsWith('arv')) return 'maariv';
  return TEFILLOS.includes(s) ? s : null;
}
/**
 * Screens use detection in seconds since the session start (session.detected), like
 * core/detect.js. The server's session.detect comes in one of two shapes:
 *  - current worker: {lineReturns, drifts, minutes, raw, gyro, posInput:{baseMs, duration}}
 *    with times in seconds from posInput.baseMs
 *  - older: {lineReturnsMs, marksMs, driftsMs, minutes:[{tMs}], window:{startMs,endMs}, raw}
 * Anything else (e.g. imported CSV history) has no motion data: detected = null, and the
 * chart and per-session counts are hidden.
 */
function toDetected(s, startMs) {
  if (s.detected) return s.detected;
  const d = s.detect;
  if (!d || !ok(startMs)) return null;
  const arr = (x) => (Array.isArray(x) ? x : []);
  if (d.posInput && ok(d.posInput.baseMs)) {
    const off = (d.posInput.baseMs - startMs) / 1000;
    const dur = ok(d.posInput.duration) ? d.posInput.duration : null;
    return {
      lineReturns: arr(d.lineReturns).filter(ok).map((t) => t + off),
      marks: null,
      drifts: arr(d.drifts).filter((x) => ok(x.t0) && ok(x.t1)).map((x) => ({ ...x, t0: x.t0 + off, t1: x.t1 + off })),
      minutes: arr(d.minutes).filter((m) => ok(m.t)).map((m) => ({ ...m, t: m.t + off })),
      window: dur !== null ? { start: off, end: off + dur } : null,
      gyro: !!d.gyro,
      raw: d.raw || null,
    };
  }
  if (Array.isArray(d.lineReturnsMs) || Array.isArray(d.driftsMs)) {
    const rel = (ms) => (ms - startMs) / 1000;
    return {
      lineReturns: arr(d.lineReturnsMs).map(rel),
      marks: arr(d.marksMs).map(rel),
      drifts: arr(d.driftsMs).map((x) => ({ t0: rel(x.t0), t1: rel(x.t1) })),
      minutes: arr(d.minutes).map((m) => ({ ...m, t: ok(m.tMs) ? rel(m.tMs) : m.t })),
      window: d.window && ok(d.window.startMs) ? { start: rel(d.window.startMs), end: rel(d.window.endMs) } : null,
      gyro: !!d.gyro,
      raw: d.raw || null,
    };
  }
  return d.raw ? { raw: d.raw, window: null, drifts: null, lineReturns: null, marks: null } : null;
}
function normSession(s) {
  const startMs = s.startMs ?? s.start ?? null;
  const endMs = s.endMs ?? s.end ?? null;
  const out = { ...s, id: String(s.id), tefillah: normTef(s.tefillah), startMs: ok(startMs) ? startMs : null, endMs: ok(endMs) ? endMs : null };
  out.detected = toDetected(s, out.startMs);
  return out;
}
/** Marks: t = seconds since the session start; section = confirmed answer or best guess. */
function normMark(m, sessions) {
  const sid = String(m.sessionId);
  const s = sessions.find((x) => x.id === sid);
  let t = null;
  if (ok(m.tMs) && ok(s?.startMs)) t = (m.tMs - s.startMs) / 1000;
  else if (ok(m.tSec)) t = m.tSec;
  else if (ok(m.t) && m.t < 1e9) t = m.t;
  else if (ok(m.t) && ok(s?.startMs)) t = (m.t - s.startMs) / 1000;
  return { ...m, id: String(m.id), sessionId: sid, t, section: m.confirmed ? (m.section ?? m.sectionGuess) : (m.sectionGuess ?? m.section ?? null) };
}
/** Words: the server calls them hebrew/meaning; screens use he/en. Soft-deleted ones are dropped. */
function normWord(w) {
  // sourceRef is saved as "<tefillah>:<section key>" by this app
  const [tef, sec] = typeof w.sourceRef === 'string' && /^[a-z]+:[\w-]+$/.test(w.sourceRef) ? w.sourceRef.split(':') : [];
  return { tefillah: tef, section: sec, ...w, id: String(w.id), he: w.he ?? w.hebrew ?? '', en: w.en ?? w.meaning ?? '' };
}
function normalize(st) {
  const sessions = (st.sessions || []).map(normSession);
  return {
    sessions,
    marks: (st.marks || []).map((m) => normMark(m, sessions)),
    words: (st.words || []).filter((w) => !w.deleted).map(normWord),
    checkins: st.checkins || [],
    settings: st.settings || {},
    calibration: st.calibration || null,
    pen: st.pen || null,
  };
}

// ---------- loading ----------
export async function init(demo) {
  store.demo = demo;
  if (demo) {
    const m = await import('./demo.js');
    const d = m.makeDemo();
    store.state = normalize(d.state);
    store.demoPen = d.pen;
    store.makeDemoSync = m.makeDemoSync;
    store.loadedMs = Date.now();
    return;
  }
  const cached = await db.getKV('state').catch(() => undefined);
  if (cached) { store.state = normalize(cached.state); store.loadedMs = cached.ms; }
}

export async function refresh() {
  if (store.demo || !configured()) return;
  try {
    const st = await api.state();
    store.state = normalize(st);
    store.loadedMs = Date.now();
    store.error = '';
    await db.setKV('state', { state: st, ms: store.loadedMs });
  } catch (e) {
    store.error = e.message;
  }
  changed();
}

// ---------- reading ----------
export const visible = () => store.state.sessions.filter((s) => !s.deleted);
export const counted = () => visible().filter((s) => !s.excluded);
export const sessionById = (id) => store.state.sessions.find((s) => s.id === String(id));
export const marksFor = (sid) => store.state.marks.filter((m) => m.sessionId === String(sid)).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
export const sessionDay = (s) => (ok(s.startMs) ? dayKey(s.startMs) : ok(s.syncedMs) ? dayKey(s.syncedMs) : null);
export const sessionsOn = (k) => visible().filter((s) => sessionDay(s) === k).sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));

const metricCache = new Map();
/** Metrics for a session: server-computed when present, else core/score.js sessionMetrics(). */
export function metricsOf(s) {
  if (!s) return null;
  if (metricCache.has(s.id)) return metricCache.get(s.id);
  const m = s.metrics || core.metricsFromDetected(s, s.detected || null) || {};
  const clean = {};
  for (const k of ['minutes', 'drifts', 'lpm', 'marks', 'focusPct']) clean[k] = ok(m[k]) ? m[k] : null;
  if (clean.focusPct !== null) clean.focusPct = Math.max(0, Math.min(100, clean.focusPct));
  if (s.timeUnknown && clean.minutes === null && ok(s.minutes)) clean.minutes = s.minutes;
  metricCache.set(s.id, clean);
  return clean;
}
/** Counted sessions in the 30 days before `s` (not including `s`). */
export function historyBefore(s, days = 30) {
  const t = s.startMs ?? Date.now();
  return counted().filter((x) => x.id !== s.id && ok(x.startMs) && x.startMs < t && x.startMs >= t - days * 864e5);
}
/** A session with its metrics attached, the shape core/score.js wants. */
export const withMetrics = (s) => ({ ...s, metrics: metricsOf(s), drifts: s.drifts || [] });

// ---------- writing (server first, then local state) ----------
async function send(fn) {
  if (store.demo) return null;
  if (!configured()) throw new Error('Add your server address in Settings first.');
  return fn();
}

export async function patchSession(id, patch) {
  const res = await send(() => api.patchSession(id, patch));
  const s = sessionById(id);
  if (s) Object.assign(s, patch, patch.tefillah ? { tefillah: normTef(patch.tefillah) } : {});
  if (res?.session) mergeIngest({ sessions: [res.session], marks: res.marks || [] });
  await saveCache();
  changed();
}
export async function postCheckin(c) {
  await send(() => api.checkin(c));
  const list = store.state.checkins;
  const i = list.findIndex((x) => String(x.sessionId) === String(c.sessionId));
  if (i >= 0) list[i] = { ...list[i], ...c }; else list.push(c);
  await saveCache();
  changed();
}
export async function confirmMark(id, section) {
  await send(() => api.patchMark(id, { section, confirmed: true }));
  const m = store.state.marks.find((x) => x.id === String(id));
  if (m) Object.assign(m, { section, sectionConfirmed: section, confirmed: true });
  await saveCache();
  changed();
}
export async function addWord(w) {
  const word = { createdMs: Date.now(), ...w };
  const res = await send(() => api.addWord({ hebrew: word.he, meaning: word.en, sourceRef: word.sourceRef ?? (word.tefillah && word.section ? `${word.tefillah}:${word.section}` : null), createdMs: word.createdMs }));
  word.id = String(res?.word?.id ?? res?.id ?? 'local-' + Date.now());
  store.state.words.push(word);
  await saveCache();
  changed();
  return word;
}
export async function deleteWord(id) {
  await send(() => api.deleteWord(id));
  store.state.words = store.state.words.filter((w) => String(w.id) !== String(id));
  await saveCache();
  changed();
}
export async function saveSettings(partial) {
  const next = { ...store.state.settings, ...partial };
  await send(() => api.putSettings(partial));
  store.state.settings = next;
  await saveCache();
  changed();
}

async function saveCache() {
  if (store.demo) return;
  await db.setKV('state', { state: store.state, ms: Date.now() }).catch(() => {});
}

/** Merges sessions/marks returned by /api/ingest into local state. */
export function mergeIngest(res) {
  if (!res) return;
  const byId = new Map(store.state.sessions.map((s) => [s.id, s]));
  for (const s of res.sessions || []) byId.set(String(s.id), normSession(s));
  store.state.sessions = [...byId.values()];
  const mById = new Map(store.state.marks.map((m) => [m.id, m]));
  const sess = store.state.sessions;
  const touched = new Set((res.sessions || []).map((x) => String(x.id)));
  for (const [id, m] of mById) if (touched.has(m.sessionId)) mById.delete(id); // server sends the full list for these
  for (const m of res.marks || []) { const n = normMark(m, sess); mById.set(n.id, n); }
  store.state.marks = [...mById.values()];
  changed();
}

// ---------- quiz stats (kept on this phone only) ----------
export function quizStats() {
  if (store.demo) return (store._demoQuiz ||= {});
  try { return JSON.parse(localStorage.getItem('kv_quiz') || '{}'); } catch { return {}; }
}
export function saveQuizStats(st) {
  if (store.demo) { store._demoQuiz = st; return; }
  localStorage.setItem('kv_quiz', JSON.stringify(st));
}
