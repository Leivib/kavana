// Synthetic pen motion with a known truth, for automated tests.
//
// IMPORTANT: these numbers are made up to exercise the code paths (does a
// return sweep after a slow line get counted once? is a double tap seen?).
// They are NOT a stand-in for real tuning: thresholds get tuned on real,
// labeled recordings with tools/tune.mjs.
//
// Units mimic the Puck: accel ~8192 per g, gyro ~114 per degree/second.

export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function gauss(rand) { return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand()); }

/**
 * script: list of steps
 *   {type:'still', sec}                      pen held still (hand tremor only)
 *   {type:'lines', n, secPerLine, returnSec} read n lines, sweep back after each
 *   {type:'tap2', gap}                       a double tap (gap seconds between taps)
 *   {type:'tap1'}                            a single bump (should NOT be a mark)
 *   {type:'drift', sec}                      stopped pointing (still-ish, small sway)
 *   {type:'walk', sec}                       pen carried around (random motion)
 * returns {samples:[[t,ax,ay,az,gx,gy,gz]], truth:{lines:[t], marks:[t], drifts:[[t0,t1]]}}
 */
export function simulate(script, { hz = 26, seed = 7, axis = [0, 0, 1], t0 = 1000, tremor = 1, lineDeg = 10, tapG = 1 } = {}) {
  const rand = rng(seed);
  const dt = 1 / hz;
  const samples = [];
  const truth = { lines: [], marks: [], drifts: [] };
  let t = t0;
  let gravity = [0, 2900, 7650]; // pen tilted
  const push = (acc, gyr) => {
    const tr = tremor;
    samples.push([
      t,
      Math.round(gravity[0] + acc[0] + gauss(rand) * 25 * tr),
      Math.round(gravity[1] + acc[1] + gauss(rand) * 25 * tr),
      Math.round(gravity[2] + acc[2] + gauss(rand) * 25 * tr),
      Math.round(gyr[0] + gauss(rand) * 60 * tr),
      Math.round(gyr[1] + gauss(rand) * 60 * tr),
      Math.round(gyr[2] + gauss(rand) * 60 * tr),
    ]);
    t += dt;
  };
  const rot = (w) => [w * axis[0], w * axis[1], w * axis[2]];
  const tilt = (w) => { // orientation drift follows the rotation a little
    gravity = [gravity[0] + w * 0.004, gravity[1], gravity[2]];
  };

  for (const st of script) {
    if (st.type === 'still' || st.type === 'drift') {
      const t1 = t;
      const n = Math.round(st.sec * hz);
      for (let i = 0; i < n; i++) push([0, 0, 0], st.type === 'drift' ? rot(Math.sin(i / hz) * 40) : [0, 0, 0]);
      if (st.type === 'drift') truth.drifts.push([t1 - t0, t - t0]);
    } else if (st.type === 'lines') {
      for (let l = 0; l < st.n; l++) {
        const spl = st.secPerLine * (0.8 + 0.4 * rand());
        const nAlong = Math.round(spl * hz);
        const wAlong = -(lineDeg * 114) / spl; // ~lineDeg degrees per line
        for (let i = 0; i < nAlong; i++) {
          const w = wAlong * (0.6 + 0.8 * rand()); // jerky word-by-word pointing
          tilt(w * dt);
          push([gauss(rand) * 60, gauss(rand) * 60, 0], rot(w));
        }
        // return sweep: fast, opposite direction, bell-shaped
        const rs = (st.returnSec || 0.35) * (0.8 + 0.4 * rand());
        const nRet = Math.max(3, Math.round(rs * hz));
        const peak = (2 * lineDeg * 114) / rs; // area ~ lineDeg degrees
        truth.lines.push(t - t0);
        for (let i = 0; i < nRet; i++) {
          const ph = Math.sin(Math.PI * (i + 0.5) / nRet);
          const w = peak * ph;
          tilt(w * dt);
          push([Math.cos(Math.PI * i / nRet) * 70 * lineDeg, 30 * lineDeg * ph, 0], rot(w));
        }
      }
    } else if (st.type === 'tap2' || st.type === 'tap1') {
      // hold still briefly, then tap (sharp accel jolt lasting ~1 sample)
      for (let i = 0; i < Math.round(0.5 * hz); i++) push([0, 0, 0], [0, 0, 0]);
      truth.marks.push(st.type === 'tap2' ? t - t0 : null);
      const tapOnce = () => {
        push([0, 0, (-6000 - rand() * 3000) * tapG], [0, 0, 0]);
        push([0, 0, 2500 * tapG], [0, 0, 0]);
      };
      tapOnce();
      if (st.type === 'tap2') {
        const gapN = Math.max(1, Math.round((st.gap || 0.25) * hz) - 2);
        for (let i = 0; i < gapN; i++) push([0, 0, 0], [0, 0, 0]);
        tapOnce();
      }
      for (let i = 0; i < Math.round(0.6 * hz); i++) push([0, 0, 0], [0, 0, 0]);
      if (truth.marks[truth.marks.length - 1] === null) truth.marks.pop();
    } else if (st.type === 'walk') {
      const n = Math.round(st.sec * hz);
      for (let i = 0; i < n; i++) {
        const w = [gauss(rand) * 1500, gauss(rand) * 1500, gauss(rand) * 1500];
        gravity = [gravity[0] + gauss(rand) * 80, gravity[1] + gauss(rand) * 80, gravity[2]];
        push([gauss(rand) * 900, gauss(rand) * 900, gauss(rand) * 900], w);
      }
    }
  }
  return { samples, truth, t0 };
}

// A whole weekday Shacharis-like session (shortened) with known truth.
export function shacharisScript({ lines = 120, marks = 3, drifts = 2, amidahSec = 240, seed = 3 } = {}) {
  const r = rng(seed);
  const s = [{ type: 'still', sec: 5 }];
  const before = Math.round(lines * 0.6);
  const markAt = new Set(Array.from({ length: marks }, (_, i) => Math.round((i + 1) * before / (marks + 1))));
  const driftAt = new Set(Array.from({ length: drifts }, (_, i) => Math.round((i + 0.5) * before / drifts) + 1));
  for (let l = 0; l < before; l++) {
    s.push({ type: 'lines', n: 1, secPerLine: 2.5 + r() * 2 });
    if (markAt.has(l)) s.push({ type: 'tap2', gap: 0.2 + r() * 0.2 });
    if (driftAt.has(l)) s.push({ type: 'drift', sec: 25 + r() * 20 });
  }
  s.push({ type: 'still', sec: amidahSec });
  s.push({ type: 'lines', n: lines - before, secPerLine: 3 });
  s.push({ type: 'tap1' });
  return s;
}
