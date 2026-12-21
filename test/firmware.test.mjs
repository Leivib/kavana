// Runs the real built firmware in a fake Puck (test/espruino-mock.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePuck } from './espruino-mock.mjs';
import { simulate } from '../tools/simulate.mjs';
import { decodeChunks, crc32, b64ToBytes } from '../core/format.js';
import { detect } from '../core/detect.js';

// Feed simulated samples at whatever rate the firmware asked for.
function play(puck, samples) {
  let next = samples[0][0];
  for (const s of samples) {
    if (s[0] < next) continue;
    puck.advance(s[0] - puck.now);
    puck.accel(s[1], s[2], s[3], s[4], s[5], s[6]);
    next = s[0] + 1 / (puck.rate || 1.6) - 1e-6;
  }
}
function stillFor(puck, sec) {
  const n = Math.round(sec * (puck.rate || 1.6));
  for (let i = 0; i < n; i++) {
    const r = puck.rate || 1.6;
    puck.advance(1 / r);
    puck.accel(0 + (i % 3), 2900, 7650 - (i % 2), 3, -2, 1);
  }
}
function download(puck, sid) {
  puck.cmd(`KV.get(${JSON.stringify(sid)})`);
  puck.advance(2); // the pen sends one chunk at a time on a timer
  const all = puck.out.slice();
  const meta = JSON.parse(all.find((l) => l.startsWith('@M')).slice(2));
  const chunks = [];
  let cur = [];
  for (const l of all) {
    if (l.startsWith('@D')) {
      const [n, , b64] = l.slice(2).split(',');
      cur.push(...b64ToBytes(b64));
      chunks[+n] = cur;
    } else if (l.startsWith('@K')) {
      const [n, len, crc] = l.slice(2).split(',').map(Number);
      const u = new Uint8Array(chunks[n] || []);
      assert.equal(u.length, len);
      assert.equal(crc32(u), crc, 'chunk crc');
      chunks[n] = u; cur = [];
    }
  }
  assert.ok(all.some((l) => l.startsWith('@E' + sid)));
  return { meta, chunks };
}

test('auto start after steady pointing, auto stop after 5 still minutes, sync, ack', () => {
  const puck = makePuck().boot();
  assert.equal(puck.rate, 1.6, 'idle at low rate');
  stillFor(puck, 60);
  assert.equal(puck.rate, 1.6, 'still pen does not start');
  const { samples, truth } = simulate([{ type: 'lines', n: 60, secPerLine: 3 }], { t0: puck.now + 0.5 });
  play(puck, samples);
  assert.equal(puck.rate, 26, 'recording at 26 Hz');
  const greenOn = puck.leds.find((l) => l[1] === 'green' && l[2] === 1);
  assert.ok(greenOn, 'green start signal');
  const endOfReading = puck.now;
  stillFor(puck, 320);
  assert.equal(puck.rate, 1.6, 'stopped after 5 still minutes');
  assert.ok(puck.leds.some((l) => l[1] === 'red' && l[2] === 1), 'red stop signal');

  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  assert.equal(hello.rec, false);
  assert.equal(hello.s.length, 1);
  const { meta, chunks } = download(puck, hello.s[0]);
  assert.ok(Math.abs(meta.last - endOfReading) < 3, `end back-dated to last movement (${meta.last} vs ${endOfReading})`);
  assert.ok(meta.first < meta.t0, 'start back-dated to first movement');
  const dec = decodeChunks(chunks, { sum: meta.sum });
  const r = detect(dec);
  // the first ~20 s of reading happen before recording starts (back-dated by time only)
  const expected = truth.lines.filter((t) => samples[0][0] + t >= meta.t0).length;
  assert.ok(Math.abs(r.lineReturns.length - expected) <= Math.ceil(expected * 0.15), `lines ${r.lineReturns.length} vs ${expected}`);

  assert.deepEqual(puck.cmd(`KV.ack(${JSON.stringify(hello.s[0])})`), ['@A' + hello.s[0]]);
  const h2 = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  assert.equal(h2.s.length, 0, 'session cleared only after ack');
  assert.equal(puck.adv.manufacturerData[1], 0, 'advertises nothing waiting');
});

test('button: hold 1 s starts and stops, quick tap shows status', () => {
  const puck = makePuck().boot();
  puck.press(0.2);
  assert.ok(puck.leds.some((l) => l[1] === 'red' && l[2] === 'pulse'), 'tap when idle = red');
  puck.press(1.2);
  assert.equal(puck.rate, 26, 'long press starts');
  puck.leds.length = 0;
  puck.press(0.2);
  assert.ok(puck.leds.some((l) => l[1] === 'blue' && l[2] === 'pulse'), 'tap when recording = blue');
  stillFor(puck, 30);
  puck.press(1.2);
  assert.equal(puck.rate, 1.6, 'long press stops');
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  assert.equal(hello.s.length, 1);
});

test('battery bump mid-recording keeps the data', () => {
  const puck = makePuck().boot();
  puck.press(1.2);
  const { samples } = simulate([{ type: 'lines', n: 20, secPerLine: 3 }], { t0: puck.now + 0.1 });
  play(puck, samples);
  // power cut: new firmware instance on the same flash, clock reset to 0
  const puck2 = makePuck({ flash: puck.files });
  puck2.setNow(5);
  puck2.boot();
  const hello = JSON.parse(puck2.cmd('KV.hello(0)')[0].slice(2));
  assert.equal(hello.boot, 2);
  assert.equal(hello.s.length, 1);
  const { meta, chunks } = download(puck2, hello.s[0]);
  assert.equal(meta.stopWhy, 'power');
  const dec = decodeChunks(chunks, { sum: meta.sum });
  assert.ok(dec.durationSec >= 40, `kept ${dec.durationSec}s (only the last <16 s may be lost)`);
});

test('storage holds well over a full day of davening', () => {
  const puck = makePuck({ capacity: 40000 }).boot();
  puck.press(1.2);
  const { samples } = simulate([{ type: 'lines', n: 100, secPerLine: 3 }], { t0: puck.now + 0.1 });
  play(puck, samples);
  puck.press(1.2);
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  const { chunks } = download(puck, hello.s[0]);
  const bytes = chunks.reduce((n, c) => n + c.length, 0);
  const minutes = (samples.at(-1)[0] - samples[0][0]) / 60;
  const perMin = bytes / minutes;
  // Puck.js v2.1 Storage is about 40 KB; the firmware itself uses about 10 KB
  const hours = (40000 - 10000) / perMin / 60;
  assert.ok(hours >= 2, `normal mode: about ${hours.toFixed(1)} hours fit (${perMin.toFixed(0)} bytes/min)`);
});

test('data-logging mode: a 25-minute session over many storage blocks decodes exactly', () => {
  const puck = makePuck({ capacity: 40000 }).boot();
  puck.cmd('KV.cfg({sum:1})');
  puck.press(1.2);
  const startT = puck.now;
  const { samples, truth } = simulate([{ type: 'lines', n: 400, secPerLine: 3.3 }], { t0: puck.now + 0.1 });
  play(puck, samples);
  puck.press(1.2);
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  const { meta, chunks } = download(puck, hello.s[0]);
  assert.ok(chunks.length >= 3, `blocks: ${chunks.length}`);
  const dec = decodeChunks(chunks, { sum: meta.sum });
  const real = meta.t1 - meta.t0;
  assert.ok(Math.abs(dec.durationSec - real) <= 2, `decoded ${dec.durationSec}s vs real ${real.toFixed(1)}s`);
  const r = detect(dec);
  assert.ok(Math.abs(r.lineReturns.length - truth.lines.length) <= truth.lines.length * 0.05, `lines ${r.lineReturns.length} vs ${truth.lines.length}`);
  // event times line up with the truth across block boundaries
  const off = samples[0][0] - meta.t0;
  const late = truth.lines.slice(-20).filter((t) => r.lineReturns.some((x) => Math.abs(x - (t + off)) < 0.6)).length;
  assert.ok(late >= 18, `late lines matched ${late}/20`);
  const bytes = chunks.reduce((n, c) => n + c.length, 0);
  const perMin = bytes / (real / 60);
  assert.ok((40000 - 10500) / perMin >= 60, `logging mode fits ${((40000 - 10500) / perMin).toFixed(0)} minutes (${perMin.toFixed(0)} B/min)`);
  void startT;
});

test('calibration streaming stops when the phone disconnects, so recording still works', () => {
  const puck = makePuck().boot();
  puck.cmd('KV.raw(1)');
  assert.equal(puck.rate, 26);
  puck.disconnect();
  assert.equal(puck.rate, 1.6, 'back to idle watching');
  const { samples } = simulate([{ type: 'lines', n: 15, secPerLine: 3 }], { t0: puck.now + 0.5 });
  play(puck, samples);
  assert.equal(puck.rate, 26, 'auto-start works again');
});

test('setting the clock during a recording is ignored (no huge catch-up after a battery change)', () => {
  const puck = makePuck().boot();
  puck.press(1.2);
  const before = puck.now;
  const out = puck.cmd('KV.time(' + Date.UTC(2026, 11, 20) + ')');
  assert.ok(out[0].startsWith('@T'));
  assert.ok(Math.abs(puck.now - before) < 1, 'clock unchanged while recording');
  puck.press(1.2);
  puck.cmd('KV.time(' + Date.UTC(2026, 11, 20) + ')');
  assert.ok(puck.now > 1.7e9, 'set after the recording stopped');
});

test('a lost kvboot file never reuses the id of an unsynced recording', () => {
  const puck = makePuck().boot();
  puck.press(1.2); stillFor(puck, 20); puck.press(1.2);
  puck.press(1.2); stillFor(puck, 20); puck.press(1.2);
  puck.files.delete('kvboot');
  const p2 = makePuck({ flash: puck.files }).boot();
  p2.press(1.2); stillFor(p2, 20); p2.press(1.2);
  const h = JSON.parse(p2.cmd('KV.hello(0)')[0].slice(2));
  assert.equal(h.s.length, 3, 'three separate recordings kept: ' + h.s.join(','));
});

test('KV.tidy only restarts the pen when nothing is recording', () => {
  const puck = makePuck().boot();
  puck.press(1.2);
  assert.deepEqual(puck.cmd('KV.tidy()'), ['@Y0']);
  puck.press(1.2);
  assert.deepEqual(puck.cmd('KV.tidy()'), ['@Y1']);
  puck.advance(1);
  assert.equal(puck.reloaded, 1);
});

// Field report 2026-12-21: the old pen code filled its storage in 4 minutes with false
// events, then its stop crashed (no red light, no session end).
// The pen software itself sits in the same Storage (file "kvfw", ~12.3 KB), so the
// realistic free space is what is left after it. (Real Puck size assumed 40 KB; check it.)
import { FIRMWARE } from '../web/gen/firmware.js';
function realPuck(capacity = 40000) {
  const flash = new Map([['kvfw', new Uint8Array(FIRMWARE.length)]]);
  return makePuck({ flash, capacity });
}

test('45 minutes of heavy, jittery pointing (normal mode): survives with room to spare, stop works', () => {
  const puck = realPuck().boot();
  puck.press(1.2);
  const script = [];
  for (let i = 0; i < 47; i++) { script.push({ type: 'lines', n: 10, secPerLine: 3 }); script.push({ type: 'walk', sec: 25 }); }
  const { samples } = simulate(script, { t0: puck.now + 0.1, tremor: 4, seed: 21 });
  play(puck, samples);
  const minutes = (samples.at(-1)[0] - samples[0][0]) / 60;
  assert.ok(minutes >= 45, 'about 45 minutes simulated: ' + minutes.toFixed(1));
  assert.equal(puck.rate, 26, 'still recording at the end');
  puck.leds.length = 0;
  puck.press(1.2);
  assert.equal(puck.rate, 1.6, 'stop worked');
  assert.ok(puck.leds.some((l) => l[1] === 'red' && l[2] === 1), 'red stop light');
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  const { meta, chunks } = download(puck, hello.s[0]);
  assert.ok(meta.t1, 'session end written');
  const dec = decodeChunks(chunks, { sum: meta.sum });
  const r = detect(dec);
  assert.ok(dec.durationSec >= minutes * 60 - 5, 'kept the whole 45 minutes (' + dec.durationSec + ' s)' + (meta.full ? ' — but storage filled' : ''));
  assert.equal(meta.full, 0, 'storage did not fill');
  // the per-minute caps held: never more than 20 spikes and 40 sweeps stored in any minute
  const perMin = {};
  for (const e of dec.events) { const k = Math.floor(e.t / 60) + ':' + (e.kind === 1 ? 's' : e.kind === 2 || e.kind === 5 ? 'w' : 'o'); perMin[k] = (perMin[k] || 0) + 1; }
  for (const [k, n] of Object.entries(perMin)) assert.ok(n <= (k.endsWith('s') ? 22 : k.endsWith('w') ? 42 : 99), k + ' ' + n); // +2: an event that starts just before a minute boundary counts in the next minute
  assert.ok(hello.free > 6000, 'room left: ' + hello.free + ' bytes; ' + r.raw.capped + ' candidates skipped by the caps');
});

test('45 minutes of heavy jitter in data-logging mode: may run low, but keeps the whole session and stops cleanly', () => {
  const puck = realPuck().boot();
  puck.cmd('KV.cfg({sum:1})');
  puck.press(1.2);
  const script = [];
  for (let i = 0; i < 47; i++) { script.push({ type: 'lines', n: 10, secPerLine: 3 }); script.push({ type: 'walk', sec: 25 }); }
  const { samples } = simulate(script, { t0: puck.now + 0.1, tremor: 4, seed: 21 });
  play(puck, samples);
  puck.leds.length = 0;
  puck.press(1.2);
  assert.ok(puck.leds.some((l) => l[1] === 'red' && l[2] === 1), 'red stop light');
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  const { meta, chunks } = download(puck, hello.s[0]);
  const dec = decodeChunks(chunks, { sum: meta.sum });
  assert.ok(dec.durationSec >= (samples.at(-1)[0] - samples[0][0]) - 5, 'whole session kept (' + dec.durationSec + ' s, low=' + meta.low + ', full=' + meta.full + ')');
});

test('a completely full pen still stops cleanly with the red light', () => {
  const puck = makePuck({ capacity: 15000 }).boot(); // tiny storage
  puck.cmd('KV.cfg({sum:1})');
  puck.press(1.2);
  const script = [];
  for (let i = 0; i < 30; i++) { script.push({ type: 'lines', n: 10, secPerLine: 3 }); script.push({ type: 'walk', sec: 20 }); }
  const { samples } = simulate(script, { t0: puck.now + 0.1, tremor: 4, seed: 5 });
  play(puck, samples);
  // fill whatever is left, so even the session-end write fails
  for (let i = 0; puck.ctx.require('Storage').getFree() > 40; i++) puck.files.set('junk' + i, new Uint8Array(Math.max(1, Math.min(500, puck.ctx.require('Storage').getFree() - 40))));
  puck.leds.length = 0;
  assert.doesNotThrow(() => puck.press(1.2));
  assert.equal(puck.rate, 1.6, 'stopped');
  assert.ok(puck.leds.some((l) => l[1] === 'red' && l[2] === 1), 'red stop light even with storage full');
  const h = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  assert.equal(h.rec, false);
  assert.equal(h.s.length, 1, 'the recording is still there to sync');
});

test('a calibration stream left on never leaves a button recording empty (real pen, 2026-12-21)', () => {
  const puck = makePuck().boot();
  puck.cmd('KV.raw(1)'); // calibration started streaming, and nothing turned it off
  puck.press(1.2);       // the user records with the button
  const { samples } = simulate([{ type: 'lines', n: 20, secPerLine: 3 }], { t0: puck.now + 0.1 });
  play(puck, samples);
  puck.press(1.2);
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  const { meta, chunks } = download(puck, hello.s[hello.s.length - 1]);
  const dec = decodeChunks(chunks, { sum: meta.sum });
  assert.ok(dec.durationSec > 50, 'recording has data: ' + dec.durationSec + ' s');
});

test('in a busy minute the pen keeps the strongest jolts, so a double tap late in the minute survives', () => {
  const puck = makePuck().boot();
  puck.press(1.2);
  // 50 s of jittery carrying (many jolts) first, then a firm double tap, then pointing
  const { samples } = simulate([{ type: 'walk', sec: 50 }, { type: 'tap2' }, { type: 'lines', n: 10, secPerLine: 3 }],
    { t0: puck.now + 0.1 });
  play(puck, samples);
  puck.press(1.2);
  const hello = JSON.parse(puck.cmd('KV.hello(0)')[0].slice(2));
  const { meta, chunks } = download(puck, hello.s[hello.s.length - 1]);
  const dec = decodeChunks(chunks, { sum: meta.sum });
  const spikes = dec.events.filter((e) => e.kind === 1);
  const weakDropped = dec.events.filter((e) => e.kind === 6).reduce((n, e) => n + (e.b || 0), 0);
  assert.ok(weakDropped > 0, 'the minute was busy enough that weaker jolts were dropped');
  const top2 = spikes.map((e) => e.mag).sort((a, b) => b - a).slice(0, 2);
  const tapT = spikes.filter((e) => e.t > 49).length;
  assert.ok(tapT >= 2, 'both taps were kept: ' + JSON.stringify(spikes.map((e) => [Math.round(e.t), e.mag])) + ' top ' + top2);
});
