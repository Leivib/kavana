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
  // Uses whatever was measured. A part that came out short becomes a note, never a stop:
  // only a part with nothing usable at all keeps the starter value for that part.
  const inPhase = (name) => (phases[name] ? samples.filter((s) => s[0] >= phases[name][0] && s[0] < phases[name][1]) : []);
  const L = inPhase('lines'), ST = inPhase('still'), TP = inPhase('taps');
  const notes = [];
  if (L.length < 26 * 3) return { ok: false, problems: ['Almost nothing was recorded while pointing along lines. Keep the pen connected and point for at least 10 seconds.'] };

  const axis = principalAxis(L);
  const loose = { spikeGate: 400, sweepGate: 800, axis };

  // 1) stillness: how much the pen jitters when you hold it still (starter value if no still part)
  let stillJerk = null;
  if (ST.length >= 26) {
    const stillE = runFeaturesFn(ST, loose).seconds.map((s) => KVdec(s.e));
    stillJerk = Math.max(20, Math.round((quantile(stillE, 0.9) || 20) * 2));
    // never so high that gentle pointing counts as "still" (stays under the quietest pointing)
    const pointE = runFeaturesFn(L, loose).seconds.map((s) => KVdec(s.e));
    const quietPointing = quantile(pointE, 0.1);
    if (quietPointing) stillJerk = Math.max(20, Math.min(stillJerk, Math.round(quietPointing * 0.7)));
  } else notes.push('The hold-still part was very short, so stillness goes back to its starting value.');

  // 2) line returns: the biggest sweeps in the lines part are your returns
  const lines = runFeaturesFn(L, loose);
  const sweeps = lines.events.filter((e) => e.kind === KIND.SWEEP_POS).map((e) => ({ mag: KVdec(e.a), along: KVdec(e.b), t: e.t }));
  const top = [...sweeps].sort((a, b) => b.mag - a.mag).slice(0, expectLines - 1);
  let line = null, minTop = null, quickest = null;
  if (top.length >= 2) {
    const others = sweeps.filter((s) => !top.includes(s));
    minTop = Math.min(...top.map((s) => s.mag));
    const maxOther = others.length ? Math.max(...others.map((s) => s.mag)) : 0;
    const minPeak = Math.round(maxOther > 0 && maxOther < minTop ? maxOther + 0.6 * (minTop - maxOther) : 0.6 * minTop);
    const minAlong = Math.round(0.35 * (median(top.map((s) => s.along)) || 0));
    line = { minPeak, minAlong, sign: 1 };
    const rt = top.map((s) => s.t).sort((a, b) => a - b);
    quickest = rt.length > 1 ? Math.min(...rt.slice(1).map((t, i) => t - rt[i])) : null;
    if (top.length < expectLines - 1) notes.push(`It felt ${top.length} line returns; that is enough to set your line setting.`);
  } else notes.push('Too few line returns were felt, so line counting goes back to its starting setting.');

  // 3) taps: the biggest spikes in the tap part. Normal taps count: a softer gate, and one
  //    double tap is enough.
  const lineJerks = lines.seconds.map((s) => KVdec(s.pk));
  const readingPeak = quantile(lineJerks, 0.95) || 0;
  let tap = null, minTap = null, tapGaps = [], clearTaps = false;
  if (TP.length >= 13) {
    const taps = runFeaturesFn(TP, { ...loose, spikeGate: 150 });
    const spikes = taps.events.filter((e) => e.kind === KIND.SPIKE).map((e) => ({ mag: KVdec(e.a), pre: KVdec(e.b), t: e.t }));
    const topTaps = [...spikes].sort((a, b) => b.mag - a.mag).slice(0, expectMarks * 2);
    if (topTaps.length >= 2) {
      minTap = Math.min(...topTaps.map((s) => s.mag));
      // just under your softest tap; above normal pointing when the taps allow it
      let minMag = Math.round(Math.max(0.6 * minTap, (stillJerk || 160) * 2)); // two faint bumps can't set it
      clearTaps = readingPeak * 1.1 < 0.9 * minTap;
      if (clearTaps) minMag = Math.round(Math.max(minMag, readingPeak * 1.1));
      else notes.push('Your taps were about as strong as normal pointing, so a mark may sometimes be missed or counted by mistake. That gets tuned later from real davening.');
      const tapTimes = topTaps.map((s) => s.t).sort((a, b) => a - b);
      for (let i = 0; i + 1 < tapTimes.length; i += 2) tapGaps.push(tapTimes[i + 1] - tapTimes[i]);
      const maxPre = Math.round(Math.max((stillJerk || 160) * 2, quantile(topTaps.map((s) => s.pre), 1) * 1.5));
      tap = { minMag, maxPre };
      if (topTaps.length < expectMarks * 2) notes.push(`It felt ${topTaps.length} taps; that is enough to set your tap setting.`);
    } else notes.push('No clear taps were felt, so taps go back to their starting setting.');
  } else notes.push('The tap part was very short, so taps go back to their starting setting.');

  if (!line && !tap && stillJerk == null) return { ok: false, problems: notes };

  // posture while pointing (for auto-start): average gravity direction
  const g = [0, 1, 2].map((i) => L.reduce((a, s) => a + s[1 + i], 0) / L.length);
  const gn = Math.hypot(...g) || 1;

  const params = { source: 'calibrated' };
  if (tap) params.tap = tap;
  if (line) params.line = line;
  const feat = { axis: axis.map((x) => Math.round(x * 1000) / 1000) };
  if (stillJerk != null) feat.stillJerk = stillJerk;
  // only make the pen more sensitive when taps were clearly sharper than pointing; otherwise
  // pointing jolts would fill the pen's per-minute room for possible taps and push real ones out
  // never above the default 1200: the pen keeps the strongest jolts each minute, so a higher
  // trigger gains nothing and would throw soft taps away for good
  if (tap && clearTaps) feat.spikeGate = Math.round(Math.min(1200, Math.max(Math.min(tap.minMag * 0.5, 1200), readingPeak, 600)));
  if (line) feat.sweepGate = Math.round(line.minPeak * 0.5);
  const pen = { feat, auto: { posture: g.map((x) => Math.round(1000 * x / gn) / 1000), idleMove: Math.max(30, stillJerk || 120) } };
  const plain = [];
  if (line) plain.push(`Line returns: a sweep back faster than ${line.minPeak} counts (your returns measured ${Math.round(minTop)} and up).`);
  if (tap) plain.push(`Taps: a jolt bigger than ${tap.minMag} counts (your taps measured ${Math.round(minTap)} and up; normal pointing peaks around ${Math.round(readingPeak)}).`);
  if (stillJerk != null) plain.push(`Still: jitter under ${stillJerk} counts as holding still.`);
  return {
    ok: true,
    problems: [],
    notes,
    params,
    pen,
    seen: { returns: top.length, taps: tapGaps.length * 2, tapGaps, quickestLine: quickest },
    plain,
  };
}
