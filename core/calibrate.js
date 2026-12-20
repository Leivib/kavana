// "Calibrate pen": turn a short guided recording into personal thresholds.
// Every number here comes from your own measured motion; nothing is guessed.
//
// The screen records three parts (raw 26 Hz samples streamed from the pen):
//   lines: you point along 10 lines (reading normally, returning to the start each time)
//   still: you hold the pen still for ~5 seconds
//   taps:  you double tap twice (two quick taps, twice)
//
// samples: [[tSec, ax, ay, az, gx, gy, gz], ...]; phases: {lines:[t0,t1], still:[t0,t1], taps:[t0,t1]}
import { runFeaturesFn } from './calibrate-runner.js';
import { KIND } from './format.js';
import { KVdec } from './features.mjs';

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };

/** Main rotation axis during the lines phase (power iteration on the gyro covariance). */
export function principalAxis(samples) {
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const s of samples) {
    const g = [s[4], s[5], s[6]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += g[i] * g[j];
  }
  let v = [1, 1, 1];
  for (let k = 0; k < 50; k++) {
    const w = [0, 1, 2].map((i) => C[i][0] * v[0] + C[i][1] * v[1] + C[i][2] * v[2]);
    const n = Math.hypot(...w) || 1;
    v = w.map((x) => x / n);
  }
  // sign: the fastest movements (the returns) should be positive
  let best = 0;
  for (const s of samples) { const p = s[4] * v[0] + s[5] * v[1] + s[6] * v[2]; if (Math.abs(p) > Math.abs(best)) best = p; }
  if (best < 0) v = v.map((x) => -x);
  return v;
}

export function calibrate(samples, phases, { expectLines = 10, expectMarks = 2 } = {}) {
  const inPhase = (name) => samples.filter((s) => s[0] >= phases[name][0] && s[0] < phases[name][1]);
  const L = inPhase('lines'), ST = inPhase('still'), TP = inPhase('taps');
  const problems = [];
  if (L.length < 26 * 15) problems.push('The lines part was too short. Point along all 10 lines.');
  if (ST.length < 26 * 3) problems.push('The hold-still part was too short.');
  if (TP.length < 26 * 2) problems.push('The double-tap part was too short.');
  if (problems.length) return { ok: false, problems };

  const axis = principalAxis(L);
  // 1) stillness: how much the pen jitters when you hold it still
  const loose = { spikeGate: 400, sweepGate: 800, axis };
  const still = runFeaturesFn(ST, loose);
  const stillE = still.seconds.map((s) => KVdec(s.e));
  const stillJerk = Math.max(20, Math.round((quantile(stillE, 0.9) || 20) * 2));

  // 2) line returns: the biggest sweeps in the lines part are your returns
  const lines = runFeaturesFn(L, loose);
  const sweeps = lines.events.filter((e) => e.kind === KIND.SWEEP_POS).map((e) => ({ mag: KVdec(e.a), along: KVdec(e.b), t: e.t }));
  const top = [...sweeps].sort((a, b) => b.mag - a.mag).slice(0, expectLines - 1); // 10 lines -> 9 or 10 returns
  if (top.length < Math.ceil(expectLines * 0.6)) problems.push(`Only ${top.length} returns were seen. Make a clear sweep back to the start of each line.`);
  const others = sweeps.filter((s) => !top.includes(s));
  const minTop = Math.min(...top.map((s) => s.mag));
  const maxOther = others.length ? Math.max(...others.map((s) => s.mag)) : 0;
  // put the line between your returns and everything else, closer to the returns' side
  const minPeak = Math.round(maxOther > 0 && maxOther < minTop ? maxOther + 0.6 * (minTop - maxOther) : 0.6 * minTop);
  const minAlong = Math.round(0.35 * (median(top.map((s) => s.along)) || 0));
  const rt = top.map((s) => s.t).sort((a, b) => a - b);
  const quickest = rt.length > 1 ? Math.min(...rt.slice(1).map((t, i) => t - rt[i])) : null;

  // 3) taps: the biggest spikes in the tap part are your taps
  const taps = runFeaturesFn(TP, loose);
  const spikes = taps.events.filter((e) => e.kind === KIND.SPIKE).map((e) => ({ mag: KVdec(e.a), pre: KVdec(e.b), t: e.t }));
  const topTaps = [...spikes].sort((a, b) => b.mag - a.mag).slice(0, expectMarks * 2);
  if (topTaps.length < expectMarks * 2) problems.push(`Only ${topTaps.length} taps were felt. Tap the pen tip firmly on the page, twice quickly, then again.`);
  const lineJerks = lines.seconds.map((s) => KVdec(s.pk));
  const minTap = Math.min(...topTaps.map((s) => s.mag));
  const readingPeak = quantile(lineJerks, 0.95) || 0;
  const minMag = Math.round(Math.max(readingPeak * 1.2, 0.5 * minTap));
  if (minMag >= minTap) problems.push('Your taps were not much sharper than normal pointing. Tap a little harder.');
  const tapTimes = topTaps.map((s) => s.t).sort((a, b) => a - b);
  const tapGaps = [];
  for (let i = 0; i + 1 < tapTimes.length; i += 2) tapGaps.push(tapTimes[i + 1] - tapTimes[i]);
  const maxPre = Math.round(Math.max(stillJerk * 2, quantile(topTaps.map((s) => s.pre), 1) * 1.5));

  // posture while pointing (for auto-start): average gravity direction
  const g = [0, 1, 2].map((i) => L.reduce((a, s) => a + s[1 + i], 0) / L.length);
  const gn = Math.hypot(...g) || 1;

  const params = {
    source: 'calibrated',
    tap: { minMag, maxPre },
    line: { minPeak, minAlong, sign: 1 },
  };
  const pen = {
    feat: {
      axis: axis.map((x) => Math.round(x * 1000) / 1000),
      stillJerk,
      spikeGate: Math.round(minMag * 0.5),
      sweepGate: Math.round(minPeak * 0.5),
    },
    auto: { posture: g.map((x) => Math.round(1000 * x / gn) / 1000), idleMove: Math.max(30, stillJerk) },
  };
  return {
    ok: problems.length === 0,
    problems,
    params,
    pen,
    seen: { returns: top.length, taps: topTaps.length, tapGaps, quickestLine: quickest },
    plain: [
      `Line returns: a sweep back faster than ${minPeak} counts (your returns measured ${Math.round(minTop)} and up).`,
      `Taps: a jolt bigger than ${minMag} counts (your taps measured ${Math.round(minTap)} and up; normal pointing peaks around ${Math.round(readingPeak)}).`,
      `Still: jitter under ${stillJerk} counts as holding still.`,
    ],
  };
}
