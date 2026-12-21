// The phone's own Kavana "server". It runs the very same code as the optional Cloudflare
// server (worker/src/app.js, copied to web/server/ by tools/build.mjs), against a SQLite
// database (sql.js) that lives in this browser's storage (IndexedDB). No internet, no key.
//
//   localRequest(method, path, body) -> parsed JSON (same answers as the server's /api)
//   exportBytes() / importBytes(u8)  -> the whole database, for backups
import { handle } from '../server/app.js';
import { parseOldCsv } from '../server/csv.js';
import { processPenItems } from '../core/process.js';
import { decodeChunks } from '../core/format.js';
import { fixClock } from '../core/sessions.js';
import { estimatePosition, learnTimeline } from '../core/position.js';
import { DEFAULT_START, TEFILLOS } from '../core/siddur.js';

const core = { processPenItems, decodeChunks, fixClock, estimatePosition, learnTimeline, DEFAULT_START, TEFILLOS, parseOldCsv };

// ---------- where the database file is kept (IndexedDB) ----------
const IDB = 'kavana-local';
function idb() {
  return new Promise((ok, fail) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((ok, fail) => {
    const q = db.transaction('files').objectStore('files').get(key);
    q.onsuccess = () => ok(q.result); q.onerror = () => fail(q.error);
  });
}
/** Writes several keys in ONE transaction (all or nothing), committed to disk before resolving. */
async function idbPutMany(entries) {
  const db = await idb();
  return new Promise((ok, fail) => {
    const tx = db.transaction('files', 'readwrite', { durability: 'strict' });
    for (const [k, v] of entries) tx.objectStore('files').put(v, k);
    tx.oncomplete = () => ok(); tx.onerror = () => fail(tx.error); tx.onabort = () => fail(tx.error);
  });
}

// ---------- one copy of the truth, even with several tabs/windows open ----------
// The database file is saved together with a version number. Before every step this copy
// checks the stored number; if another tab or the installed app saved since, it reloads
// first, so an old open copy can never write its stale data over newer data.
// Web Locks make the check-and-write atomic across tabs.
let memVer = 0;
function withLock(fn) {
  return navigator.locks?.request ? navigator.locks.request('kavana-db', fn) : fn();
}
async function saveDb(d1, extra = []) {
  memVer += 1;
  await idbPutMany([['db', d1.db.export()], ['ver', memVer], ...extra]);
  d1.dirty = false;
}

// ---------- sql.js ----------
let SQLp = null;
function loadSql() {
  if (SQLp) return SQLp;
  SQLp = new Promise((ok, fail) => {
    if (globalThis.initSqlJs) return ok(globalThis.initSqlJs);
    const s = document.createElement('script');
    s.src = new URL('../vendor/sql-wasm.js', import.meta.url).href;
    s.onload = () => ok(globalThis.initSqlJs);
    s.onerror = () => fail(new Error('Could not load the on-phone database. Check your connection and reload once.'));
    document.head.appendChild(s);
  }).then((init) => init({ locateFile: (f) => new URL('../vendor/' + f, import.meta.url).href }));
  return SQLp;
}

let schemaText = null;
async function schema() {
  if (!schemaText) schemaText = await (await fetch(new URL('../server/schema.sql', import.meta.url))).text();
  return schemaText;
}

// ---------- a Cloudflare-D1-shaped wrapper around sql.js (what app.js expects) ----------
class Stmt {
  constructor(d1, sql, params = []) { this.d1 = d1; this.sql = sql; this.params = params; }
  bind(...values) { return new Stmt(this.d1, this.sql, values.map((v) => (v === undefined ? null : v))); }
  _rows() {
    const st = this.d1.db.prepare(this.sql);
    try {
      st.bind(this.params);
      const out = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally { st.free(); }
  }
  _runSync() {
    if (/^\s*(select|with)\b/i.test(this.sql)) return { success: true, results: this._rows(), meta: { changes: 0 } };
    this.d1.db.run(this.sql, this.params);
    this.d1.dirty = true;
    const changes = this.d1.db.getRowsModified();
    const id = this.d1.db.exec('SELECT last_insert_rowid() AS id')[0]?.values?.[0]?.[0] ?? null;
    return { success: true, results: [], meta: { changes, last_row_id: id } };
  }
  async all() { return { success: true, results: this._rows(), meta: { changes: 0 } }; }
  async first(col) { const r = this._rows()[0]; if (!r) return null; return col ? r[col] : r; }
  async run() { return this._runSync(); }
  async raw() { return this._rows().map((r) => Object.values(r)); }
}
class D1 {
  constructor(db) { this.db = db; this.dirty = false; }
  prepare(sql) { return new Stmt(this, sql); }
  async batch(list) {
    this.db.run('BEGIN');
    try { const out = list.map((s) => s._runSync()); this.db.run('COMMIT'); return out; }
    catch (e) { this.db.run('ROLLBACK'); throw e; }
  }
  async exec(sql) { this.db.exec(sql); this.dirty = true; return { count: 1, duration: 0 }; }
}

let d1p = null;
async function openDb(bytes) {
  const SQL = await loadSql();
  const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
  db.exec(await schema()); // CREATE ... IF NOT EXISTS: adds new tables, never changes data
  return new D1(db);
}
async function getDb() {
  const stored = (await idbGet('ver')) || 0;
  if (!d1p || stored !== memVer) {
    d1p = idbGet('db').then((b) => openDb(b ? new Uint8Array(b) : null));
    memVer = stored;
  }
  return d1p;
}

// Every change is written to the phone's storage before the answer comes back,
// so a recording is never acknowledged to the pen without being saved here.
let chain = Promise.resolve();
function serial(fn) { const run = () => withLock(fn); const p = chain.then(run, run); chain = p.catch(() => {}); return p; }

export function localRequest(method, path, body) {
  return serial(async () => {
    const d1 = await getDb();
    const init = { method, headers: {} };
    if (body !== undefined) {
      if (typeof body === 'string') { init.headers['Content-Type'] = 'text/plain'; init.body = body; }
      else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    }
    const res = await handle(new Request('https://phone.local/api' + path, init), { DB: d1, LOCAL: true }, core);
    if (d1.dirty) { await saveDb(d1); notifyChanged(); }
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) { const e = new Error(data.error || `Problem ${res.status}`); e.status = res.status; throw e; }
    return data;
  });
}

// ---------- whole-database copies (backups) ----------
export async function exportBytes() {
  return serial(async () => (await getDb()).db.export());
}

/** Replace everything on this phone with a backup. Checks it first; throws a plain message if bad. */
export async function importBytes(u8) {
  return serial(async () => {
    let test;
    try { test = await openDb(u8); test.db.exec('SELECT count(*) FROM sessions'); }
    catch { throw new Error('That file is not a Kavana backup (or it is damaged). Nothing was changed.'); }
    // keep the copy that was here, just in case (one level of undo)
    const old = await idbGet('db');
    d1p = Promise.resolve(test);
    await saveDb(test, old ? [['db-before-import', old]] : []);
    notifyChanged();
  });
}

export async function counts() {
  return serial(async () => {
    const db = (await getDb()).db;
    const n = (t, w = '') => db.exec(`SELECT count(*) FROM ${t} ${w}`)[0].values[0][0];
    return { sessions: n('sessions', 'WHERE deleted = 0'), words: n('words', 'WHERE deleted = 0'), recordings: n('raw_logs') };
  });
}

// lets the optional server backup know there is something new to send
const listeners = new Set();
export function onChanged(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notifyChanged() { for (const f of listeners) { try { f(); } catch { /* ignore */ } } }
