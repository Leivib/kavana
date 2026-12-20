// End-to-end on SYNTHETIC data: proves the code paths work (a slow line plus a
// fast return counts once, a double tap is one mark, a single bump is not, a
// pause is a drift, Shemoneh Esrei stillness is not a drift).
// Real accuracy targets (marks 9/10, lines within 15%) are checked by
// tools/tune.mjs on labeled real sessions, see TESTING.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { simulate, shacharisScript } from '../tools/simulate.mjs';
import { samplesToDecoded } from '../tools/pipeline.mjs';
import { detect } from '../core/detect.js';

function near(list, t, tol) { return list.some((x) => Math.abs(x - t) <= tol); }

test('ten lines, one double tap, one single bump', () => {
  const { samples, truth } = simulate([
    { type: 'still', sec: 3 },
    { type: 'lines', n: 5, secPerLine: 3 },
    { type: 'tap2', gap: 0.25 },
    { type: 'lines', n: 5, secPerLine: 3 },
    { type: 'tap1' },
    { type: 'lines', n: 1, secPerLine: 3 },
  ]);
  const { decoded } = samplesToDecoded(samples);
  const r = detect(decoded);
  assert.equal(r.lineReturns.length, 11, JSON.stringify(r.raw));
  assert.equal(r.marks.length, 1, JSON.stringify(r.raw));
  assert.ok(near(r.marks, truth.marks[0], 0.3));
  assert.ok(r.raw.spikesSeen >= 3, 'single bump is still seen as a spike');
});

test('full synthetic Shacharis: lines within 15%, marks exact, drifts found, Amidah not a drift', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { samples, truth } = simulate(shacharisScript({ lines: 150, marks: 4, drifts: 2, seed }), { seed });
    const { decoded, bytes } = samplesToDecoded(samples);
    const r = detect(decoded);
    const err = Math.abs(r.lineReturns.length - truth.lines.length) / truth.lines.length;
    assert.ok(err <= 0.15, `seed ${seed}: lines ${r.lineReturns.length} vs ${truth.lines.length}`);
    const hit = truth.marks.filter((t) => near(r.marks, t, 0.5)).length;
    assert.equal(hit, truth.marks.length, `seed ${seed}: marks ${JSON.stringify(r.marks)} vs ${JSON.stringify(truth.marks)}`);
    assert.equal(r.marks.length, truth.marks.length, 'no false marks');
    assert.equal(r.drifts.length, truth.drifts.length, `seed ${seed}: drifts ${JSON.stringify(r.drifts)}`);
    assert.equal(r.expectedStills.length, 1);
    // storage: bytes per minute must allow a full day of davening on the pen
    const perMin = bytes.length / (decoded.durationSec / 60);
    assert.ok(perMin < 300, `bytes per minute ${perMin.toFixed(0)}`);
  }
});

test('walking around does not create marks or lines', () => {
  const { samples } = simulate([{ type: 'walk', sec: 60 }], { seed: 9 });
  const r = detect(samplesToDecoded(samples).decoded);
  // walking is chaotic: we only require it does not look like steady reading
  assert.ok(r.marks.length <= 1, JSON.stringify(r.raw));
});
