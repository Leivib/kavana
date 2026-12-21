#!/usr/bin/env node
// Download your labeled sessions (raw pen data + your labels) for tools/tune.mjs.
//
//   KAVANA_API=https://kavana-server.<you>.workers.dev/api KAVANA_KEY=... node tools/fetch-labeled.mjs
//
// Saves one file per session in data/private/labeled/ (this folder is never committed).
import { mkdirSync, writeFileSync } from 'node:fs';

const api = process.env.KAVANA_API;
const key = process.env.KAVANA_KEY;
if (!api || !key) {
  console.log('Set KAVANA_API (your Worker address ending in /api) and KAVANA_KEY first.');
  process.exit(1);
}
const res = await fetch(api.replace(/\/$/, '') + '/labeled', { headers: { Authorization: 'Bearer ' + key } });
if (!res.ok) { console.log('Server said', res.status, await res.text()); process.exit(1); }
const { sessions } = await res.json();
const dir = new URL('../data/private/labeled/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const s of sessions) writeFileSync(new URL(`${s.id}.json`, dir), JSON.stringify({ items: s.items, label: s.label }));
console.log(`Saved ${sessions.length} labeled sessions to data/private/labeled/`);
