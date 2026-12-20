#!/usr/bin/env node
// Tune the detection thresholds on REAL labeled sessions.
//
//   node tools/tune.mjs data/private/labeled/          (a folder of labeled session files)
//   node tools/tune.mjs --check data/private/labeled/  (only report how the current params do)
//
// A labeled session file is what the app's "Label for tuning" button saves (or
// what tools/fetch-labeled.mjs downloads):
//   { "items": [ {meta, chunksB64, hello, phoneNowMs} ... ],
//     "label": { "marks": 2, "lines": 22, "minutes": 35, "where": "around Ashrei" } }
// "lines" is optional (only for tests where you counted lines, e.g. one page).
// Use data-logging mode (KV.cfg({sum:1}) / the app toggle) when recording these.
//
// What it does: tries many combinations of the strict rules in core/detect.js and
// picks the one that best matches your labels. It can only make the rules STRICTER
// than the pen's loose measuring gates (the pen did not record weaker candidates).
// It prints whether the targets are met: marks 9 out of 10 right with almost no false
// ones, and line counts within 15%.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeChunks, b64ToBytes } from '../core/format.js';
import { detect, mergeParams, DEFAULT_PARAMS } from '../core/detect.js';

const args = process.argv.slice(2);
const check = args.includes('--check');
const dir = args.find((a) => !a.startsWith('--'));
if (!dir) { console.log('usage: node tools/tune.mjs [--check] <folder of labeled sessions> [--params current.json]'); process.exit(1); }
const pi = args.indexOf('--params');
const current = mergeParams(DEFAULT_PARAMS, pi >= 0 ? JSON.parse(readFileSync(args[pi + 1], 'utf8')) : null);

const files = statSync(dir).isDirectory() ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f)) : [dir];
const sessions = files.map((f) => {
  const j = JSON.parse(readFileSync(f, 'utf8'));
  // join the session's recordings in time order (same as the server does)
  const parts = j.items.map((it) => decodeChunks(it.chunksB64.map(b64ToBytes), { sum: it.meta.sum || 1 }));
  const seconds = [], events = [];
  for (const p of parts) {
    const off = seconds.length;
    p.seconds.forEach((s) => seconds.push({ ...s, i: off + s.i }));
    p.events.forEach((e) => events.push({ ...e, t: e.t + off }));
  }
  const stillRuns = [];
  let rs = null;
  for (const s of seconds) { if (s.still && rs === null) rs = s.i; if (!s.still && rs !== null) { stillRuns.push({ i0: rs, i1: s.i }); rs = null; } }
  if (rs !== null) stillRuns.push({ i0: rs, i1: seconds.length });
  return { file: f, label: j.label || {}, decoded: { seconds, events, stillRuns, durationSec: seconds.length } };
}).filter((s) => s.label.marks != null || s.label.lines != null);

if (!sessions.length) { console.log('No labeled sessions found (need label.marks and/or label.lines).'); process.exit(1); }

function evaluate(params) {
  let markErr = 0, markTrue = 0, markRight = 0, falseMarks = 0, lineFails = 0, lineN = 0, cost = 0;
  const rows = [];
  for (const s of sessions) {
    const r = detect(s.decoded, params);
    const row = { file: s.file.split(/[\\/]/).pop(), marks: r.marks.length, lines: r.lineReturns.length };
    if (s.label.marks != null) {
      markTrue += s.label.marks;
      markRight += Math.min(r.marks.length, s.label.marks);
      falseMarks += Math.max(0, r.marks.length - s.label.marks);
      markErr += Math.abs(r.marks.length - s.label.marks);
      row.marksTrue = s.label.marks;
    }
    if (s.label.lines != null) {
      lineN++;
      const e = Math.abs(r.lineReturns.length - s.label.lines) / Math.max(1, s.label.lines);
      if (e > 0.15) lineFails++;
      cost += e * 4;
      row.linesTrue = s.label.lines; row.lineErrPct = Math.round(e * 100);
    }
    rows.push(row);
  }
  cost += markErr * 2 + falseMarks * 3;
  return { cost, markTrue, markRight, falseMarks, lineFails, lineN, rows };
}

function report(name, ev) {
  console.log(`\n${name}`);
  for (const r of ev.rows) console.log(`  ${r.file}: marks ${r.marks}${r.marksTrue != null ? ' (true ' + r.marksTrue + ')' : ''}, lines ${r.lines}${r.linesTrue != null ? ` (true ${r.linesTrue}, off ${r.lineErrPct}%)` : ''}`);
  const markRate = ev.markTrue ? ev.markRight / ev.markTrue : null;
  console.log(`  marks right: ${ev.markRight}/${ev.markTrue}${markRate != null ? ` (${Math.round(markRate * 100)}%)` : ''}, false marks: ${ev.falseMarks}` +
    `  -> target 90%: ${markRate == null ? 'no mark labels' : markRate >= 0.9 && ev.falseMarks <= Math.ceil(ev.markTrue * 0.05) ? 'MET' : 'not met'}`);
  console.log(`  line counts within 15%: ${ev.lineN - ev.lineFails}/${ev.lineN}  -> ${ev.lineN ? (ev.lineFails === 0 ? 'MET' : 'not met') : 'no line labels'}`);
}

const base = evaluate(current);
report('Current thresholds:', base);
if (check) process.exit(0);

// candidate values come from the recorded candidates themselves (no invented numbers)
const allEv = sessions.flatMap((s) => s.decoded.events);
const qs = (arr) => { const s = [...new Set(arr.map((x) => Math.round(x)))].sort((a, b) => a - b); const out = []; for (let i = 0; i < 12; i++) out.push(s[Math.floor(i * (s.length - 1) / 11)]); return [...new Set(out)].filter((x) => x != null); };
const spikeMags = qs(allEv.filter((e) => e.kind === 1).map((e) => e.mag));
const spikePres = qs(allEv.filter((e) => e.kind === 1).map((e) => e.pre));
const sweepMags = qs(allEv.filter((e) => e.kind === 2 || e.kind === 5).map((e) => e.mag));
const sweepAlong = qs(allEv.filter((e) => e.kind === 2 || e.kind === 5).map((e) => e.pre));

let best = { cost: base.cost, params: current, ev: base };
for (const minMag of spikeMags) for (const maxPre of spikePres) {
  const p = mergeParams(current, { tap: { minMag, maxPre } });
  const ev = evaluate(p);
  if (ev.cost < best.cost) best = { cost: ev.cost, params: p, ev };
}
for (const minPeak of sweepMags) for (const minAlong of [0, ...sweepAlong]) {
  const p = mergeParams(best.params, { line: { minPeak, minAlong } });
  const ev = evaluate(p);
  if (ev.cost < best.cost) best = { cost: ev.cost, params: p, ev };
}
best.params.source = 'tuned';
report('Best thresholds found:', best.ev);
console.log('\n' + JSON.stringify({ tap: best.params.tap, line: best.params.line }, null, 2));
writeFileSync('tuned-params.json', JSON.stringify(best.params, null, 2));
console.log(`\nSaved to tuned-params.json (${sessions.length} sessions). Check with a few NEW sessions before trusting it:`);
console.log('thresholds that only fit the sessions they were tuned on are not proven.');
