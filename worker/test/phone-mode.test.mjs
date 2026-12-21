// The same server code as it runs ON THE PHONE (web/local/backend.js passes env.LOCAL, no key),
// plus the optional server-backup and inbox endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1 } from './helpers/fake-d1.mjs';

const { default: worker } = await import('../src/index.js');

function caller(env, key) {
  return async (method, path, body) => {
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    const res = await worker.fetch(new Request('https://x.test' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() };
  };
}

test('on the phone (LOCAL) no key is needed; on a server a key still is', async () => {
  const phone = caller({ DB: new FakeD1(), LOCAL: true });
  assert.equal((await phone('GET', '/api/state')).status, 200);
  assert.equal((await phone('POST', '/api/words', { hebrew: 'שלום', meaning: 'peace' })).status, 200);
  const server = caller({ DB: new FakeD1(), KAVANA_KEY: 'k' });
  assert.equal((await server('GET', '/api/state')).status, 401);
  assert.equal((await caller({ DB: new FakeD1(), KAVANA_KEY: 'k' }, 'k')('GET', '/api/state')).status, 200);
});

test('server backup: store, replace and read back the phone database copy', async () => {
  const call = caller({ DB: new FakeD1(), KAVANA_KEY: 'k' }, 'k');
  assert.equal((await call('GET', '/api/backup')).body.backup, null);
  const big = 'A'.repeat(400000);
  assert.equal((await call('PUT', '/api/backup', { ms: 1, sha: 'abc', bytes: 9, counts: { sessions: 2 }, parts: [big, 'BB'] })).status, 200);
  assert.equal((await call('PUT', '/api/backup', { ms: 2, sha: 'def', bytes: 3, counts: { sessions: 3 }, parts: ['CC'] })).status, 200);
  const r = (await call('GET', '/api/backup')).body.backup;
  assert.deepEqual(r.parts, ['CC'], 'old parts replaced');
  assert.equal(r.sha, 'def');
  assert.equal(r.counts.sessions, 3);
  assert.equal((await call('PUT', '/api/backup', { parts: [] })).status, 400);
});

test('inbox: recordings the server received come back as phone items, in order, once', async () => {
  const env = { DB: new FakeD1(), KAVANA_KEY: 'k' };
  const call = caller(env, 'k');
  for (const [i, ms] of [[1, 1000], [2, 2000]]) {
    await env.DB.prepare(`INSERT INTO raw_logs (pen_boot, pen_sid, pen_t0, meta_json, hello_json, phone_now_ms, time_unknown, bytes_b64, chunks_json, received_ms)
      VALUES (1, ?, ?, ?, ?, 5, 0, 'AAA=', ?, ?)`).bind(String(i), 100 * i, JSON.stringify({ sid: String(i), boot: 1, t0: 100 * i }), '{"boot":1}', '["AAA="]', ms).run();
  }
  const all = (await call('GET', '/api/inbox?since=0')).body;
  assert.equal(all.items.length, 2);
  assert.deepEqual(all.items[0].chunksB64, ['AAA=']);
  assert.equal(all.items[1].meta.sid, '2');
  assert.ok(all.last > 0);
  assert.equal((await call('GET', '/api/inbox?since=' + all.last)).body.items.length, 0);
});

test('server backup: a phone with fewer davenings cannot replace a bigger backup by accident', async () => {
  const call = caller({ DB: new FakeD1(), KAVANA_KEY: 'k' }, 'k');
  await call('PUT', '/api/backup', { ms: 1, sha: 'a', counts: { sessions: 12 }, parts: ['X'] });
  const r = await call('PUT', '/api/backup', { ms: 2, sha: 'b', counts: { sessions: 0 }, parts: ['Y'] });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /12 davenings/);
  assert.deepEqual((await call('GET', '/api/backup')).body.backup.parts, ['X'], 'old backup kept');
  assert.equal((await call('PUT', '/api/backup', { ms: 3, sha: 'c', counts: { sessions: 0 }, parts: ['Z'], force: true })).status, 200);
});

test('inbox: recordings uploaded together (same time) are never skipped across pages', async () => {
  const env = { DB: new FakeD1(), KAVANA_KEY: 'k' };
  const call = caller(env, 'k');
  for (let i = 1; i <= 120; i++) {
    await env.DB.prepare(`INSERT INTO raw_logs (pen_boot, pen_sid, pen_t0, meta_json, hello_json, phone_now_ms, time_unknown, bytes_b64, chunks_json, received_ms)
      VALUES (1, ?, ?, ?, '{}', 5, 0, 'AAA=', '["AAA="]', 7777)`).bind(String(i), i, JSON.stringify({ sid: String(i) })).run();
  }
  let since = 0, got = 0;
  for (;;) { const r = (await call('GET', '/api/inbox?since=' + since)).body; got += r.items.length; since = r.last; if (!r.next) break; }
  assert.equal(got, 120);
});
