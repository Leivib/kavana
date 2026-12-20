// Writes SYNTHETIC labeled sessions to data/examples/ so the replay and tuning
// tools can be tried without a pen. They are made-up motion, not real davening.
import { writeFileSync, mkdirSync } from 'node:fs';
import { simulate, shacharisScript } from './simulate.mjs';
import { runFeatures } from './pipeline.mjs';
import { encodeSession, bytesToB64 } from '../core/format.js';

mkdirSync(new URL('../data/examples/', import.meta.url), { recursive: true });
const person = { axis: [0.6, 0, 0.8], lineDeg: 6, tapG: 0.6 };
[1, 2, 3].forEach((seed) => {
  const marks = seed;
  const { samples, truth } = simulate(shacharisScript({ lines: 90, marks, drifts: 1, seed, amidahSec: 200 }), { ...person, seed });
  const { seconds, events } = runFeatures(samples, { spikeGate: 700, sweepGate: 1400 }); // data-logging mode gates
  const bytes = encodeSession(seconds, events, { sum: 1 });
  const nowSec = 1766236800 + seed * 86400; // pen clock was set
  const file = {
    synthetic: true,
    items: [{ meta: { sid: String(seed), boot: 1, t0: nowSec, first: nowSec, why: 'button', sum: 1, gyro: 1 },
      chunksB64: [bytesToB64(bytes)], hello: { boot: 1, now: nowSec + 7200 }, phoneNowMs: (nowSec + 7200) * 1000 }],
    label: { marks: truth.marks.length, lines: truth.lines.length, note: 'synthetic example' },
  };
  writeFileSync(new URL(`../data/examples/synthetic-${seed}.json`, import.meta.url), JSON.stringify(file));
});
console.log('wrote data/examples/synthetic-1..3.json');
