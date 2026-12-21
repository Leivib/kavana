// The strict rules. Turns the pen's measurements (core/format.js decodeChunks)
// into line returns, marks (double taps) and drifts, and keeps raw counts so
// the sync summary can show "seen" next to "counted".
//
// The numbers in DEFAULT_PARAMS are STARTING POINTS only. They are replaced by
// (1) the "Calibrate pen" screen (core/calibrate.js) and (2) tools/tune.mjs run
// on real, labeled sessions. Every value is in the same raw units the pen logs.
import { KIND } from './format.js';
import { KV_FEATURE_DEFAULTS } from './features.mjs';

export const DEFAULT_PARAMS = {
  version: 1,
  source: 'starter', // 'starter' | 'calibrated' | 'tuned'
  tap: {
    minMag: 7000,   // GUESS until a real tap recording exists: a tap's jolt must be at least this big.
                    // (2026-12-21, one unlabeled real session: pointing per-second peaks reached 13000)
    maxPre: 1000,   // GUESS: "nearly still" just before the 1st tap; real pointing measured ~550-900
    gapMin: 0.15,   // seconds between the two taps of a double tap
    gapMax: 0.5,
    markGap: 3,     // at least 3 seconds between marks
  },
  line: {
    minPeak: 3000,     // the return sweep must be at least this fast
    minAlong: 50,      // GUESS: movement along the line before a return (real, unlabeled: ~80 both ways)
    refractory: 1.5,   // at most one line return per 1.5 seconds
    sign: 'auto',      // which sweep direction is "return": 'auto', 1 (+) or -1 (-)
  },
  drift: {
    minSec: 20,        // still this long in the middle of davening = a drift
    expectedSec: 150,  // still this long = an expected stop (Shemoneh Esrei), not a drift
  },
};

export function mergeParams(base, over) {
  const out = JSON.parse(JSON.stringify(base));
  if (!over) return out;
  for (const k of Object.keys(over)) {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]) && out[k] && typeof out[k] === 'object') {
      Object.assign(out[k], over[k]);
    } else out[k] = over[k];
  }
  return out;
}

/** Which way is "back to the start of the line" for this session? */
export function returnSign(events, lp) {
  if (lp.sign === 1 || lp.sign === -1) return lp.sign;
  let pos = 0, neg = 0;
  for (const e of events) {
    if (e.mag < lp.minPeak || e.pre < lp.minAlong) continue;
    if (e.kind === KIND.SWEEP_POS) pos++;
    else if (e.kind === KIND.SWEEP_NEG) neg++;
  }
  return neg > pos ? -1 : 1;
}

export function detectLines(events, lp) {
  const sign = returnSign(events, lp);
  const want = sign > 0 ? KIND.SWEEP_POS : KIND.SWEEP_NEG;
  const lines = [];
  const rej = { tooSoon: 0, weak: 0, noAlong: 0, wrongWay: 0 };
  let seen = 0, last = -1e9;
  for (const e of events) {
    if (e.kind !== KIND.SWEEP_POS && e.kind !== KIND.SWEEP_NEG) continue;
    seen++;
    if (e.kind !== want) { rej.wrongWay++; continue; }
    if (e.mag < lp.minPeak) { rej.weak++; continue; }
    if (e.pre < lp.minAlong) { rej.noAlong++; continue; }
    if (e.t - last < lp.refractory) { rej.tooSoon++; continue; }
    lines.push(e.t);
    last = e.t;
  }
  return { lines, seen, sign, rejected: rej, rejectedTotal: rej.tooSoon + rej.weak + rej.noAlong + rej.wrongWay };
}

export function detectMarks(events, tp) {
  const spikes = events.filter((e) => e.kind === KIND.SPIKE);
  const taps = spikes.filter((e) => e.mag >= tp.minMag);
  const marks = [];
  let pairs = 0, lastMark = -1e9;
  for (let i = 0; i < taps.length - 1; i++) {
    const a = taps[i], b = taps[i + 1];
    const gap = b.t - a.t;
    if (gap < tp.gapMin || gap > tp.gapMax) continue;
    pairs++;
    if (a.pre > tp.maxPre) continue;
    if (a.t - lastMark < tp.markGap) { i++; continue; }
    marks.push(a.t);
    lastMark = a.t;
    i++; // the second tap is used up
  }
  return { marks, spikesSeen: spikes.length, tapsAccepted: taps.length, tapPairs: pairs };
}

/** Active window: from first movement to last movement (end is back-dated). */
export function activeWindow(seconds) {
  let a = -1, b = -1;
  for (let i = 0; i < seconds.length; i++) if (!seconds[i].still) { if (a < 0) a = i; b = i; }
  if (a < 0) return { start: 0, end: 0 };
  return { start: a, end: b + 1 };
}

export function detectDrifts(stillRuns, win, dp) {
  const drifts = [], expected = [];
  for (const r of stillRuns) {
    const i0 = Math.max(r.i0, win.start), i1 = Math.min(r.i1, win.end);
    const len = i1 - i0;
    if (len <= 0 || i0 === win.start || i1 === win.end) continue; // not "in the middle"
    if (len >= dp.expectedSec) expected.push({ t0: i0, t1: i1 });
    else if (len >= dp.minSec) drifts.push({ t0: i0, t1: i1 });
  }
  return { drifts, expected };
}

/**
 * decoded: result of decodeChunks
 * returns everything in seconds relative to the pen's t0.
 */
export function detect(decoded, params) {
  const P = mergeParams(DEFAULT_PARAMS, params);
  const win = activeWindow(decoded.seconds);
  const inWin = (t) => t >= win.start - 1 && t <= win.end + 1;
  const events = decoded.events.filter((e) => inWin(e.t));
  const L = detectLines(events, P.line);
  const M = detectMarks(events, P.tap);
  const D = detectDrifts(decoded.stillRuns, win, P.drift);
  const buttonTaps = events.filter((e) => e.kind === KIND.BTN_TAP).map((e) => e.t);
  // gyro on? the pen's meta says (meta.gyro); older data: any sweep seen
  const gyro = decoded.gyro != null ? !!decoded.gyro : decoded.events.some((e) => e.kind === KIND.SWEEP_POS || e.kind === KIND.SWEEP_NEG);

  // minute by minute, for the chart
  const minutes = [];
  for (let m = win.start; m < win.end; m += 60) {
    const end = Math.min(win.end, m + 60);
    let active = 0;
    for (let i = m; i < end; i++) if (!decoded.seconds[i].still) active++;
    const inDrift = D.drifts.some((d) => d.t0 < end && d.t1 > m);
    minutes.push({
      t: m, active: active / (end - m),
      lines: L.lines.filter((t) => t >= m && t < end).length,
      drift: inDrift,
    });
  }

  return {
    params: { version: P.version, source: P.source },
    window: win,
    lineReturns: L.lines,
    marks: M.marks,
    buttonTaps,
    drifts: D.drifts,
    expectedStills: D.expected,
    minutes,
    gyro,
    raw: {
      spikesSeen: M.spikesSeen,
      tapsAccepted: M.tapsAccepted,
      tapPairs: M.tapPairs,
      marks: M.marks.length,
      sweepsSeen: L.seen,
      linesCounted: L.lines.length,
      linesRejected: L.rejectedTotal,
      linesRejectedWhy: L.rejected,
      returnSign: L.sign,
      // candidates the pen skipped because of its per-minute limit (a sign of jitter or a loose gate)
      capped: decoded.events.filter((e) => e.kind === KIND.CAPPED).reduce((n, e) => n + e.a, 0),
      // sharp jolts above today's pen trigger (older recordings used a lower one)
      strongSpikes: decoded.events.filter((e) => e.kind === KIND.SPIKE && e.mag >= KV_FEATURE_DEFAULTS.spikeGate).length,
    },
  };
}
