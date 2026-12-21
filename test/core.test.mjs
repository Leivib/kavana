import test from 'node:test';
import assert from 'node:assert/strict';
import { simulate, shacharisScript } from '../tools/simulate.mjs';
import { samplesToDecoded } from '../tools/pipeline.mjs';
import { detect } from '../core/detect.js';
import { calibrate } from '../core/calibrate.js';
import { fixClock, mergeSessions, guessTefillah, SANE_SEC } from '../core/sessions.js';
import { estimatePosition, learnTimeline } from '../core/position.js';
import { sectionsFor } from '../core/siddur.js';
import { processPenItems } from '../core/process.js';
import { encodeSession, bytesToB64, crc32 } from '../core/format.js';
import { runFeatures } from '../tools/pipeline.mjs';
import { sessionMetrics, compareToBaseline, factors, coach } from '../core/score.js';

function calSession(opts) {
  const { samples } = simulate([
    { type: 'still', sec: 2 },
    { type: 'lines', n: 10, secPerLine: 3 },
    { type: 'still', sec: 6 },
    { type: 'tap2', gap: 0.25 }, { type: 'still', sec: 1 }, { type: 'tap2', gap: 0.3 },
    { type: 'still', sec: 1 },
  ], opts);
  const t = (s) => samples[0][0] + s;
  // the screen knows when each part started and ended
  const linesEnd = samples.findIndex((s, i) => i > 60 && Math.abs(s[4]) + Math.abs(s[5]) + Math.abs(s[6]) < 400 && s[0] > t(30));
  const tl = samples[linesEnd][0];
  return { samples, phases: { lines: [t(0), tl + 0.5], still: [tl + 1, tl + 6], taps: [tl + 6.5, samples.at(-1)[0]] } };
}

test('calibration adapts to a different person/pen (weak sweeps, light taps, other axis)', () => {
  const person = { axis: [1, 0, 0], lineDeg: 4, tapG: 0.45, seed: 11 };
  const { samples, phases } = calSession(person);
  const cal = calibrate(samples, phases);
  assert.ok(cal.ok, cal.problems.join(' | '));
  assert.ok(Math.abs(cal.pen.feat.axis[0]) > 0.95, 'found the rotation axis');
  // now a real-length session by the same person
  const { samples: s2, truth } = simulate(shacharisScript({ lines: 100, marks: 3, drifts: 1, seed: 5 }), person);
  const withDefaults = detect(samplesToDecoded(s2).decoded);
  const withCal = detect(samplesToDecoded(s2, cal.pen.feat).decoded, cal.params);
  const errCal = Math.abs(withCal.lineReturns.length - truth.lines.length) / truth.lines.length;
  assert.ok(errCal <= 0.15, `calibrated lines ${withCal.lineReturns.length} vs ${truth.lines.length}`);
  assert.equal(withCal.marks.length, truth.marks.length, `calibrated marks ${withCal.marks.length} vs ${truth.marks.length}`);
  // and the starter values really were wrong for this person (that's why we calibrate)
  const errDef = Math.abs(withDefaults.lineReturns.length - truth.lines.length) / truth.lines.length;
  assert.ok(errDef > 0.15 || withDefaults.marks.length !== truth.marks.length, 'starter values were already fine; test is not meaningful');
});

test('clock fixing: same power-up, battery changed, changed twice', () => {
  const now = Date.UTC(2026, 11, 20, 13, 0, 0);
  // pen clock reset to 0 at boot 3; session at pen time 100, sync at pen time 4000
  const r1 = fixClock({ boot: 3, t0: 100 }, { boot: 3, now: 4000 }, now);
  assert.equal(r1.timeUnknown, false);
  assert.equal(100 * 1000 + r1.offsetMs, now - 3900 * 1000);
  const r2 = fixClock({ boot: 2, t0: SANE_SEC + 500 }, { boot: 3, now: 50 }, now);
  assert.equal(r2.offsetMs, 0);
  const r3 = fixClock({ boot: 2, t0: 100 }, { boot: 3, now: 50 }, now);
  assert.equal(r3.timeUnknown, true);
});

test('merge sessions under 10 minutes apart, drop under 2 minutes', () => {
  const m = 60000;
  const out = mergeSessions([
    { startMs: 0, endMs: 20 * m }, { startMs: 26 * m, endMs: 40 * m }, // 6 min gap -> merge
    { startMs: 100 * m, endMs: 101 * m }, // 1 min -> drop
    { startMs: 200 * m, endMs: 230 * m },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].parts.length, 2);
  assert.equal(out[0].endMs, 40 * m);
});

test('tefillah guess by time of day (New York, December)', () => {
  const at = (h, mi) => Date.UTC(2026, 11, 20, h + 5, mi); // EST = UTC-5
  assert.equal(guessTefillah(at(7, 30)), 'Shacharis');
  assert.equal(guessTefillah(at(13, 30)), 'Mincha');
  assert.equal(guessTefillah(at(16, 20)), 'Mincha'); // sunset ~4:32 pm
  assert.equal(guessTefillah(at(19, 0)), 'Maariv');
});

test('siddur sections: Monday has Torah reading and long Tachanun, Tuesday not', () => {
  const mon = sectionsFor('Shacharis', { dateMs: Date.UTC(2026, 11, 21, 12), tz: 'America/New_York' });
  const tue = sectionsFor('Shacharis', { dateMs: Date.UTC(2026, 11, 22, 12), tz: 'America/New_York' });
  assert.ok(mon.some((s) => s.key === 'torah'));
  assert.ok(!tue.some((s) => s.key === 'torah'));
  assert.ok(mon.find((s) => s.key === 'tachanun').letters > tue.find((s) => s.key === 'tachanun').letters);
  assert.equal(mon[0].key, 'hodu', 'Shacharis starts at Hodu by default');
});

test('mark placement: synthetic Shacharis, guess is right for most marks', () => {
  // Build a session that walks through the real sections at a steady pace,
  // with Shemoneh Esrei standing still, and marks in known sections.
  const secs = sectionsFor('Shacharis', { dateMs: Date.UTC(2026, 11, 22, 12), tz: 'America/New_York' });
  const secPerLetter = 0.06;
  let t = 0;
  const lineReturns = [], stills = [], truth = [];
  for (const s of secs) {
    const dur = s.still ? 330 : s.letters * secPerLetter;
    if (s.still) stills.push({ t0: t, t1: t + dur });
    else {
      const n = Math.round(s.letters / 45);
      for (let i = 0; i < n; i++) lineReturns.push(t + (i + 1) * dur / n);
      if (s.key === 'shema') stills.push({ t0: t + 2, t1: t + 14 }); // eyes covered
      if (s.key === 'tachanun') stills.push({ t0: t + 0.4 * dur, t1: t + 0.4 * dur + 40 });
      truth.push({ key: s.key, t: t + dur * 0.5 });
    }
    t += dur;
  }
  let right = 0;
  for (const m of truth) {
    const r = estimatePosition({ tefillah: 'Shacharis', dateMs: Date.UTC(2026, 11, 22, 12), tz: 'America/New_York', duration: t, markSec: m.t, lineReturns, stills, drifts: [] });
    if (r.section === m.key) right++;
  }
  assert.ok(right / truth.length >= 0.8, `${right}/${truth.length} right`);
});

test('learned timeline is used', () => {
  const tl = learnTimeline([
    { tefillah: 'Shacharis', section: 'ashrei', markSec: 1500, duration: 2400 },
    { tefillah: 'Shacharis', section: 'ashrei', markSec: 1520, duration: 2400 },
  ]);
  assert.ok(Math.abs(tl.Shacharis.sections.ashrei.frac - 0.63) < 0.01);
  const r = estimatePosition({ tefillah: 'Shacharis', duration: 2400, markSec: 1510, lineReturns: [], stills: [], drifts: [], timeline: tl });
  assert.equal(r.section, 'ashrei');
});

test('processPenItems: two recordings 6 minutes apart (long Shemoneh Esrei) become one session', () => {
  const sync = { hello: { boot: 1, now: 10000 }, phoneNowMs: Date.UTC(2026, 11, 22, 13, 30) };
  const mk = (script, seed) => {
    const { samples } = simulate(script, { seed });
    const { seconds, events } = runFeatures(samples);
    return encodeSession(seconds, events, { sum: 5 });
  };
  const a = mk([{ type: 'lines', n: 60, secPerLine: 3 }, { type: 'tap2' }, { type: 'lines', n: 20, secPerLine: 3 }], 1);
  const b = mk([{ type: 'lines', n: 50, secPerLine: 3 }], 2);
  const items = [
    { meta: { sid: '1', boot: 1, t0: 5000, first: 4980, why: 'auto', sum: 5 }, chunksB64: [bytesToB64(a)], ...sync },
    { meta: { sid: '2', boot: 1, t0: 5000 + 280 + 360, first: 5000 + 280 + 340, why: 'auto', sum: 5 }, chunksB64: [bytesToB64(b)], ...sync },
  ];
  const out = processPenItems(items, { tz: 'America/New_York' });
  assert.equal(out.sessions.length, 1);
  const s = out.sessions[0];
  assert.deepEqual(s.penKeys, ['1:1', '1:2']);
  assert.equal(s.tefillah, 'Shacharis');
  assert.equal(s.marks.length, 1);
  assert.ok(s.marks[0].position && s.marks[0].position.section, 'mark has a section guess');
  assert.ok(s.metrics.lines >= 120 && s.metrics.lines <= 135, `lines ${s.metrics.lines}`);
  assert.ok(s.metrics.focusPct != null);
  assert.equal(s.suspect, null);
  void crc32;
});

test('scores: hidden until valid; baseline needs 3 sessions; factors need 3 yes and 3 no', () => {
  const det = { window: { start: 0, end: 60 }, drifts: [], expectedStills: [], lineReturns: [1], marks: [], gyro: true };
  const m = sessionMetrics(det);
  assert.equal(m.focusPct, null, 'one minute is too short for a score');
  const mk = (id, day, pct, tef = 'Shacharis') => ({ id, tefillah: tef, startMs: Date.UTC(2026, 11, day), metrics: { focusPct: pct, minutes: 30, drifts: 1, lpm: 6, marks: 1 } });
  const hist = [mk('a', 1, 70), mk('b', 2, 72)];
  const cur = mk('c', 10, 80);
  assert.equal(compareToBaseline(cur, hist).focusPct, null);
  hist.push(mk('d', 3, 74));
  assert.equal(compareToBaseline(cur, hist).focusPct.delta, 8);
  assert.equal(coach(cur, hist).title, 'Strong Shacharis');
  const ss = [mk('1', 1, 80), mk('2', 2, 82), mk('3', 3, 84), mk('4', 4, 60), mk('5', 5, 62), mk('6', 6, 64)];
  const ci = { 1: { minyan: 1 }, 2: { minyan: 1 }, 3: { minyan: 1 }, 4: { minyan: 0 }, 5: { minyan: 0 } };
  assert.equal(factors(ci, ss).length, 0, 'only 2 "no" answers so far');
  ci[6] = { minyan: 0 };
  assert.deepEqual(factors(ci, ss).map((r) => [r.key, r.diff]), [['minyan', 20]]);
});

// Known gap (2026-12-21): with line settings from the first real recording, a simulated walk counts
// as lines, and no check tested on real data tells carrying from pointing yet. Needs one real
// 'carried' recording. Kept so it is not forgotten.
test('a pen carried around for 4 minutes is flagged, not silently counted', { todo: 'needs a real carried-pen recording' }, () => {
  const { samples } = simulate([{ type: 'walk', sec: 240 }], { seed: 3 });
  const { seconds, events } = runFeatures(samples);
  const bytes = encodeSession(seconds, events, { sum: 5 });
  const out = processPenItems([{ meta: { sid: '9', boot: 1, t0: 5000, why: 'auto', first: 4980, sum: 5, gyro: 1 }, chunksB64: [bytesToB64(bytes)], hello: { boot: 1, now: 9000 }, phoneNowMs: Date.UTC(2026, 11, 22, 18) }], {});
  assert.equal(out.sessions.length, 1);
  assert.ok(out.sessions[0].suspect, JSON.stringify(out.sessions[0].raw));
});

test('chazaras hashatz: a 9-minute still pause (pen auto-stops at 5) is joined back into one davening', () => {
  const sync = { hello: { boot: 1, now: 20000 }, phoneNowMs: Date.UTC(2026, 11, 22, 14, 0) };
  const mk = (n, seed) => { const { samples } = simulate([{ type: 'lines', n, secPerLine: 3 }], { seed }); const { seconds, events } = runFeatures(samples); return { bytes: encodeSession(seconds, events, { sum: 5 }), sec: samples.length / 26 }; };
  const a = mk(200, 1), b = mk(60, 2);
  const gap = 9 * 60; // from last movement before chazaras to the first pointing after
  // the pen stays on 5 more minutes after the last movement (auto-stop), then restarts later
  const metaA = { sid: '1', boot: 1, t0: 5000, why: 'auto', first: 4980, sum: 5, gyro: 1 };
  const t0B = 5000 + Math.round(a.sec) + gap;
  const metaB = { sid: '2', boot: 1, t0: t0B, why: 'auto', first: t0B - 20, sum: 5, gyro: 1 };
  const items = [{ meta: metaA, chunksB64: [bytesToB64(a.bytes)], ...sync }, { meta: metaB, chunksB64: [bytesToB64(b.bytes)], ...sync }];
  const out = processPenItems(items, { tz: 'America/New_York' });
  assert.equal(out.sessions.length, 1, 'one davening');
  // and a real gap (e.g. 15 minutes away) stays two separate recordings
  const metaC = { ...metaB, sid: '3', t0: 5000 + Math.round(a.sec) + 15 * 60, first: 5000 + Math.round(a.sec) + 15 * 60 - 20 };
  const out2 = processPenItems([items[0], { ...items[1], meta: metaC }], { tz: 'America/New_York' });
  assert.equal(out2.sessions.length, 2);
});

test('calibration uses what it got: only 6 lines and soft taps still give settings, never a restart', () => {
  const { samples } = simulate([
    { type: 'still', sec: 2 }, { type: 'lines', n: 6, secPerLine: 3 }, { type: 'still', sec: 6 },
    { type: 'tap2', gap: 0.25 }, { type: 'still', sec: 1 },
  ], { tapG: 0.25, seed: 4 });
  const t0 = samples[0][0];
  const T = samples.at(-1)[0];
  const cal = calibrate(samples, { lines: [t0, T - 9], still: [T - 8, T - 3.5], taps: [T - 3.5, T] });
  assert.equal(cal.ok, true, JSON.stringify(cal.problems || cal.notes));
  assert.ok(cal.params.line, 'line setting from 6 lines');
  assert.ok(cal.params.tap, 'tap setting from one soft double tap');
  assert.ok(cal.params.tap.minMag > 0);
});

test('tefillah names come from New Haven zmanim (sunset 4:25, nightfall 4:56 on Dec 21)', async () => {
  const { guessTefillah, zmanim } = await import('../core/sessions.js');
  const at = (iso) => guessTefillah(Date.parse(iso));
  const z = zmanim(Date.parse('2026-12-21T21:47:00Z'));
  const hm = (t) => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
  assert.equal(hm(z.shkiah), '4:25 PM');
  assert.equal(hm(z.tzeis), '4:56 PM');
  assert.equal(at('2026-12-21T16:47:00-05:00'), 'Mincha');   // the real 4:47 PM recording
  assert.equal(at('2026-12-21T17:10:00-05:00'), 'Maariv');
  assert.equal(at('2026-12-21T20:00:00-05:00'), 'Maariv');   // UTC is already the next day
  assert.equal(at('2026-12-21T07:00:00-05:00'), 'Shacharis');
  assert.equal(at('2026-12-21T13:00:00-05:00'), 'Mincha');
  assert.equal(at('2026-06-21T20:40:00-04:00'), 'Mincha');   // summer: sunset 8:28 PM
  assert.equal(at('2026-06-21T21:30:00-04:00'), 'Maariv');
});
