// The phone's own database (web/local/backend.js) with a stand-in for the browser's
// IndexedDB, so the exact code that runs on the phone is tested here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
globalThis.initSqlJs = require('sql.js');
const disk = new Map(); // what IndexedDB would hold, shared by every "tab"
function req(fn) { const r = {}; queueMicrotask(() => { try { r.result = fn(); r.onsuccess?.(); } catch (e) { r.error = e; r.onerror?.(); } }); return r; }
globalThis.indexedDB = {
  open() {
    const r = {};
    const db = {
      createObjectStore() {},
      transaction() {
        const tx = { objectStore: () => ({ get: (k) => req(() => disk.get(k)), put: (v, k) => { disk.set(k, v?.slice ? v.slice() : v); } }) };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    };
    queueMicrotask(() => { r.result = db; r.onsuccess(); });
    return r;
  },
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (u) => (String(u).startsWith('file:') ? new Response(readFileSync(fileURLToPath(String(u)), 'utf8')) : realFetch(u));

const url = new URL('../web/local/backend.js', import.meta.url).href;
const tabA = await import(url + '?tab=A');
const tabB = await import(url + '?tab=B'); // a second open copy of the app
const example = JSON.parse(readFileSync(new URL('../data/examples/synthetic-1.json', import.meta.url), 'utf8'));

test('works with no server and no key; a recording added twice is kept once', async () => {
  const r = await tabA.localRequest('POST', '/ingest', { items: example.items });
  assert.equal(r.added, 1);
  assert.equal((await tabA.localRequest('POST', '/ingest', { items: example.items })).added, 0);
  assert.equal((await tabA.counts()).sessions, 1);
});

test('two open copies never overwrite each other', async () => {
  await tabA.localRequest('POST', '/words', { hebrew: 'שלום', meaning: 'peace' });
  await tabB.localRequest('POST', '/words', { hebrew: 'אמת', meaning: 'truth' }); // B was opened before A's change
  await tabA.localRequest('POST', '/words', { hebrew: 'חסד', meaning: 'kindness' });
  const a = await tabA.counts(), b = await tabB.counts();
  assert.equal(a.words, 3, 'tab A sees all three words');
  assert.equal(b.words, 3, 'tab B sees all three words');
  assert.equal(a.sessions, 1, 'the davening from the first test is still there');
});

test('import replaces the data, keeps an undo copy, and refuses a bad file', async () => {
  const before = await tabA.exportBytes();
  await tabA.localRequest('POST', '/words', { hebrew: 'תורה', meaning: 'Torah' });
  await tabA.importBytes(before);
  assert.equal((await tabA.counts()).words, 3);
  assert.ok(disk.get('db-before-import'), 'previous data kept as one undo copy');
  await assert.rejects(() => tabA.importBytes(new Uint8Array([1, 2, 3])), /not a Kavana backup/);
  assert.equal((await tabB.counts()).words, 3, 'the other copy sees the import too');
});
