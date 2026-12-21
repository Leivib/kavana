#!/usr/bin/env node
// Take your labeled sessions out of a Kavana backup file (Settings -> Export backup) for tuning.
//
//   node tools/labeled-from-backup.mjs kavana-backup-2026-12-21.json
//   node tools/tune.mjs data/private/labeled/
//
// Saves one file per labeled session in data/private/labeled/ (never committed).
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import worker from '../worker/src/index.js';

const file = process.argv[2];
if (!file) { console.log('usage: node tools/labeled-from-backup.mjs <kavana-backup.json>'); process.exit(1); }
const backup = JSON.parse(readFileSync(file, 'utf8'));
if (backup.format !== 'kavana-backup') { console.log('That is not a Kavana backup file.'); process.exit(1); }
const bytes = gunzipSync(Buffer.from(backup.data, 'base64'));

const initSqlJs = createRequire(import.meta.url)('sql.js');
const SQL = await initSqlJs();
const db = new SQL.Database(bytes);

// the small D1-shaped wrapper the server code expects (same as web/local/backend.js)
class Stmt {
  constructor(sql, params = []) { this.sql = sql; this.params = params; }
  bind(...v) { return new Stmt(this.sql, v.map((x) => (x === undefined ? null : x))); }
  rows() { const s = db.prepare(this.sql); try { s.bind(this.params); const o = []; while (s.step()) o.push(s.getAsObject()); return o; } finally { s.free(); } }
  async all() { return { results: this.rows() }; }
  async first(c) { const r = this.rows()[0]; return r ? (c ? r[c] : r) : null; }
  async run() { db.run(this.sql, this.params); return { meta: { changes: db.getRowsModified() } }; }
}
const env = { LOCAL: true, DB: { prepare: (sql) => new Stmt(sql), batch: async (l) => Promise.all(l.map((s) => s.run())) } };

const res = await worker.fetch(new Request('https://phone.local/api/labeled'), env);
const { sessions } = await res.json();
const dir = new URL('../data/private/labeled/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const s of sessions) writeFileSync(new URL(`${s.id}.json`, dir), JSON.stringify({ items: s.items, label: s.label }));
console.log(`Saved ${sessions.length} labeled sessions to data/private/labeled/`);
