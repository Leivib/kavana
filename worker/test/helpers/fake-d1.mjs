// A small in-memory stand-in for Cloudflare D1, built on node:sqlite, so the worker's real
// SQL runs against the real schema.sql in tests. Covers prepare/bind/run/all/first/raw/batch/exec.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SCHEMA = fileURLToPath(new URL('../../schema.sql', import.meta.url));

function checkValue(v, i) {
  // D1 rejects undefined; booleans are a common bug, so we reject them too.
  if (v === undefined) throw new Error(`D1_TYPE_ERROR: bind value ${i + 1} is undefined`);
  if (typeof v === 'boolean') throw new Error(`D1_TYPE_ERROR: bind value ${i + 1} is a boolean; use 0/1`);
  if (typeof v === 'object' && v !== null && !(v instanceof Uint8Array)) {
    throw new Error(`D1_TYPE_ERROR: bind value ${i + 1} is an object`);
  }
  return v;
}

class FakeStatement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...values) {
    if (values.length > 100) throw new Error(`D1 limit: ${values.length} bound values (max 100)`);
    return new FakeStatement(this.db, this.sql, values.map(checkValue));
  }
  _stmt() {
    return this.db.sqlite.prepare(this.sql);
  }
  async all() {
    const rows = this._stmt().all(...this.params);
    return { success: true, results: rows.map((r) => ({ ...r })), meta: { changes: 0 } };
  }
  async first(col) {
    const row = this._stmt().get(...this.params);
    if (!row) return null;
    return col ? row[col] : { ...row };
  }
  async run() {
    return this._runSync();
  }
  _runSync() {
    const s = this._stmt();
    if (/^\s*(select|with)\b/i.test(this.sql)) {
      const rows = s.all(...this.params);
      return { success: true, results: rows, meta: { changes: 0 } };
    }
    const r = s.run(...this.params);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async raw() {
    const s = this._stmt();
    s.setReturnArrays?.(true);
    return s.all(...this.params);
  }
}

export class FakeD1 {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec(readFileSync(SCHEMA, 'utf8'));
  }
  prepare(sql) {
    return new FakeStatement(this, sql);
  }
  async batch(statements) {
    // D1 runs a batch as one transaction: all or nothing.
    this.sqlite.exec('BEGIN');
    try {
      const out = statements.map((s) => s._runSync());
      this.sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      this.sqlite.exec('ROLLBACK');
      throw e;
    }
  }
  async exec(sql) {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }
}
