#!/usr/bin/env node
// Replay recorded pen data through the detection code and print what it finds.
//
//   node tools/replay.mjs <file.json> [--params params.json] [--settings settings.json]
//
// <file.json> is a labeled session file (see tools/tune.mjs) or a plain
// {items:[{meta, chunksB64, hello, phoneNowMs}]} as uploaded by the phone.
import { readFileSync } from 'node:fs';
import { processPenItems } from '../core/process.js';

const args = process.argv.slice(2);
if (!args.length) {
  console.log('usage: node tools/replay.mjs <session.json> [--params params.json] [--settings settings.json]');
  process.exit(1);
}
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? JSON.parse(readFileSync(args[i + 1], 'utf8')) : undefined; };
const file = JSON.parse(readFileSync(args[0], 'utf8'));
const settings = { tz: 'America/New_York', ...(opt('--settings') || {}) };
const params = opt('--params');
if (params) settings.params = params;

const out = processPenItems(file.items, settings);
for (const s of out.sessions) {
  const r = s.raw;
  const t = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: settings.tz, hour: 'numeric', minute: '2-digit' });
  console.log(`\n${s.tefillah}  ${s.date}  ${t(s.startMs)} - ${t(s.endMs)}  (${s.metrics.minutes} min, pen parts ${s.penKeys.join(' ')})`);
  console.log(`  Kavana %: ${s.metrics.focusPct ?? '-'}   drifts: ${s.metrics.drifts ?? '-'}   lines/min: ${s.metrics.lpm ?? '-'}`);
  console.log(`  taps:  ${r.spikesSeen} spikes seen -> ${r.tapsAccepted} strong enough -> ${r.tapPairs} pairs -> ${r.marks} marks`);
  console.log(`  lines: ${r.sweepsSeen} sweeps seen -> ${r.linesRejected} rejected ${JSON.stringify(r.linesRejectedWhy)} -> ${r.linesCounted} counted`);
  for (const m of s.marks) {
    const p = m.position;
    console.log(`  mark at ${Math.floor(m.tSec / 60)}:${String(Math.round(m.tSec % 60)).padStart(2, '0')}  -> ${p ? `${p.sectionName} (${p.level}, ${Math.round(p.confidence * 100)}%)` : '?'}`);
  }
  if (file.label) console.log('  label:', JSON.stringify(file.label));
}
if (out.dropped.length) console.log(`\n${out.dropped.length} short recording(s) under 2 minutes were dropped.`);
if (out.unknownTime.length) console.log(`${out.unknownTime.length} recording(s) have an unknown time (battery changed twice before syncing).`);
