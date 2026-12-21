// Loads the shared logic from ./core/*.js (copied next to web/ by tools/build.mjs) and
// the generated files from ./gen/. Every module is loaded on its own, so one missing or
// broken file does not take the whole app down. When a core function is missing the app
// uses the small, honest stand-ins in fallback.js (they never invent scores: a value they
// cannot compute is null and the screen hides it).
import * as fb from './fallback.js';

const NAMES = ['score', 'siddur', 'format', 'detect', 'calibrate', 'sessions', 'position', 'process'];
export const mods = {};
export const missing = [];

export async function loadCore() {
  await Promise.all(NAMES.map(async (n) => {
    try {
      mods[n] = await import(`./core/${n}.js`);
    } catch (e) {
      mods[n] = null;
      missing.push(n);
      console.warn(`[kavana] core/${n}.js not loaded:`, e.message);
    }
  }));
}

function pick(mod, name, fallback) {
  const f = mods[mod]?.[name];
  return typeof f === 'function' ? f : fallback;
}
function safe(fn, args, fallback) {
  try {
    return fn(...args);
  } catch (e) {
    console.warn('[kavana] core call failed, using fallback', e);
    return fallback ? fallback(...args) : null;
  }
}

// ---- score.js ----
// core/ uses capitalized tefillah names ("Shacharis"); the app and the server use
// lowercase keys. These adapters translate at the boundary.
const TCAP = { shacharis: 'Shacharis', mincha: 'Mincha', maariv: 'Maariv' };
const forCore = (s) => ({ ...s, tefillah: TCAP[s.tefillah] || s.tefillah });

/** Metrics from detected results, only used when the server did not send metrics. */
export function metricsFromDetected(session, detected) {
  const f = mods.score?.sessionMetrics;
  if (typeof f === 'function' && detected?.window && detected?.drifts) {
    try { return f({ expectedStills: [], marks: [], lineReturns: [], gyro: false, ...detected }); } catch (e) { console.warn(e); }
  }
  return fb.sessionMetrics(session, detected);
}

/** compareToBaseline(session, history): {n, focusPct:{avg, delta, dir, better}|null, minutes, drifts, lpm, marks} */
export function compare(session, history) {
  const f = mods.score?.compareToBaseline;
  if (typeof f === 'function') {
    try { return f(forCore(session), history.map(forCore)); } catch (e) { console.warn(e); }
  }
  return fb.compareToBaseline(session, history);
}

/** coach(session, history): {title, text} | null */
export function coachFor(session, history) {
  if (session.coach) return session.coach; // sample data (?demo=1) carries its own text
  const f = mods.score?.coach;
  if (typeof f === 'function') {
    try {
      const c = f(forCore(session), history.map(forCore));
      return c ? (typeof c === 'string' ? { title: null, text: c } : c) : null;
    } catch (e) { console.warn(e); }
  }
  return fb.coach(session);
}

/** factors(checkinsBySessionId, sessions): [{key, label, diff, yesN, noN}] */
export function factorsFor(checkins, sessions) {
  const map = {};
  for (const c of checkins || []) map[c.sessionId] = c;
  const f = mods.score?.factors;
  if (typeof f === 'function') {
    try { return f(map, sessions); } catch (e) { console.warn(e); }
  }
  return fb.factors(map, sessions);
}

/** weeklySummary(sessions, words, {weekStartMs, weekEndMs}) -> {text} | null, or undefined when core has none. */
export function weekly(sessions, words, range) {
  const f = mods.score?.weeklySummary;
  if (typeof f !== 'function') return undefined;
  try {
    return f(sessions.map(forCore), words.map((w) => ({ ...w, created_ms: w.createdMs })), range);
  } catch (e) {
    console.warn(e);
    return undefined;
  }
}

/** focusWord(words) -> word | undefined when core has none. */
export function pickFocusWord(words) {
  const f = mods.score?.focusWord;
  if (typeof f !== 'function') return undefined;
  try {
    const mapped = words.map((w) => ({ ...w, created_ms: w.createdMs, quiz_right: w.quizRight || 0, quiz_wrong: w.quizWrong || 0, _w: w }));
    return f(mapped)?._w ?? null;
  } catch (e) {
    console.warn(e);
    return undefined;
  }
}

// ---- siddur.js ----
/** [{key, name, he, refs:[sefaria refs]}] for a tefillah ('shacharis' | 'mincha' | 'maariv'). */
export function sections(tefillah) {
  const all = mods.siddur?.allSections;
  if (typeof all === 'function') {
    try {
      const list = all(TCAP[tefillah] || tefillah);
      if (list?.length) return list.map((x) => ({ ...x, refs: x.refs || (x.sefariaRef ? [x.sefariaRef] : []) }));
    } catch (e) { console.warn(e); }
  }
  return (fb.SECTIONS[tefillah] || []).map((x) => ({ ...x, refs: [x.sefariaRef] }));
}
export function startPointOptions(tefillah) {
  const sp = mods.siddur?.START_POINTS?.[TCAP[tefillah]] ?? mods.siddur?.START_POINTS?.[tefillah];
  const secs = sections(tefillah);
  if (!Array.isArray(sp)) return secs;
  const keys = sp.map((x) => (typeof x === 'string' ? x : x.key));
  const list = secs.filter((s) => keys.includes(s.key));
  return list.length ? list : secs;
}
export function defaultStartPoint(tefillah) {
  const d = mods.siddur?.DEFAULT_START;
  return d?.[TCAP[tefillah]] || d?.[tefillah] || fb.DEFAULT_START[tefillah];
}

// ---- format.js / detect.js (used to show sync counts when the server can't be reached) ----
export function decodeAndDetect(chunks, params, meta) {
  const decode = mods.format?.decodeChunks;
  const detect = mods.detect?.detect;
  if (typeof decode !== 'function' || typeof detect !== 'function') return null;
  try {
    const decoded = decode(chunks, { sum: meta?.sum || 1 });
    return { decoded, detected: detect(decoded, params || mods.detect.DEFAULT_PARAMS) };
  } catch (e) {
    console.warn('[kavana] local decode failed', e);
    return null;
  }
}

/** Instant on-phone preview of downloaded items (core/process.js). -> {sessions:[...]} | null */
export function preview(items, settings) {
  const f = mods.process?.processPenItems;
  if (typeof f !== 'function') return null;
  try { return f(items, settings || {}); } catch (e) { console.warn('[kavana] preview failed', e); return null; }
}

// ---- calibrate.js ----
export function calibrate(samples, script) {
  const f = mods.calibrate?.calibrate;
  if (typeof f !== 'function') throw new Error('The calibration code is not installed yet (core/calibrate.js).');
  return f(samples, script);
}

// ---- generated files ----
export async function loadFirmware() {
  const m = await import('./gen/firmware.js');
  if (!m.FIRMWARE) throw new Error('The pen software file is empty.');
  return { code: m.FIRMWARE, version: m.FIRMWARE_VERSION || '?' };
}
export async function loadFeatures() {
  try {
    const m = await import('./gen/features.mjs');
    return m.KVFeatures || m.default || null;
  } catch {
    return null;
  }
}
