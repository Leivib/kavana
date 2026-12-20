// The worker with the REAL core/ (as deployed: src/index.js). Data is encoded exactly the
// way the pen writes it (core/format.js encodeSession). Skips if core/ is missing.
// Note: run `node tools/build.mjs` first (it generates core/features.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeD1 } from './helpers/fake-d1.mjs';

const need = ['process', 'format', 'sessions', 'position', 'siddur', 'features.mjs'];
const missing = need.filter((m) => !existsSync(fileURLToPath(new URL(`../../core/${m.includes('.') ? m : m + '.js'}`, import.meta.url))));
const skip = missing.length > 0 && `core/ not ready: ${missing.join(', ')} (run node tools/build.mjs)`;

const PHONE_NOW = Date.UTC(2026, 11, 20, 14, 0); // 9:00 New York
const HELLO = { fw: '1.0.0', now: 1_000_000, boot: 3, bat: 90, free: 30000, rec: false, s: [] };

async function setup() {
  const { default: worker, core } = await import('../src/index.js');
  const format = await import('../../core/format.js');
  const env = { DB: new FakeD1(), KAVANA_KEY: 'k' };
  const call = async (method, path, body) => {
    const res = await worker.fetch(
      new Request(`https://api.test${path}`, {
        method,
        headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );
    return { status: res.status, body: await res.json() };
  };
  // A recording `agoMin` before sync: `pattern` is a list of [seconds, still?] blocks.
  const rec = (sid, agoMin, pattern, { boot = 3, open = false } = {}) => {
    const seconds = [];
    for (const [n, still] of pattern) for (let i = 0; i < n; i++) seconds.push(still ? { e: 0, pk: 0, f: 1 } : { e: 40, pk: 20, f: 0 });
    const b64 = Buffer.from(format.encodeSession(seconds, [])).toString('base64');
    const t0 = HELLO.now - agoMin * 60;
    const end = t0 + seconds.length;
    return {
      meta: { sid, boot, t0, first: t0, t1: open ? null : end, last: open ? null : end, why: 'button', fw: '1.0.0', n: 1 },
      chunksB64: [b64],
      hello: HELLO,
      phoneNowMs: PHONE_NOW,
    };
  };
  return { core, call, rec, env };
}

test('index.js wires every core function the worker uses', { skip }, async () => {
  const { core } = await import('../src/index.js');
  for (const k of ['processPenItems', 'decodeChunks', 'fixClock', 'estimatePosition', 'learnTimeline', 'parseOldCsv']) {
    assert.equal(typeof core[k], 'function', k);
  }
  assert.ok(Array.isArray(core.TEFILLOS) && core.TEFILLOS.length === 3);
  assert.equal(typeof core.DEFAULT_START, 'object');
});

test('real core: one recording in, one session out, no NaN, idempotent', { skip }, async () => {
  const { call, rec } = await setup();
  const item = rec('1a', 60, [[600, false], [60, true], [600, false]]);
  const r = await call('POST', '/api/ingest', { items: [item] });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  assert.equal(r.body.sessions.length, 1);
  const s = r.body.sessions[0];
  assert.equal(s.startMs, PHONE_NOW - 60 * 60000);
  assert.equal(s.endMs, PHONE_NOW - 60 * 60000 + 1260 * 1000);
  assert.equal(s.tefillah, 'Shacharis');
  assert.equal(s.metrics.minutes, 21);
  assert.equal(s.detect.posInput.duration, 1260);
  assert.deepEqual(s.detect.posInput.stills, [{ t0: 600, t1: 660 }]);
  assert.ok(!JSON.stringify(r.body).includes('NaN'));
  const again = await call('POST', '/api/ingest', { items: [item] });
  assert.equal(again.body.duplicates, 1);
  assert.equal((await call('GET', '/api/state')).body.sessions.length, 1);
});

test('real core: merging across uploads, battery bump, unknown time, reprocess, change tefillah', { skip }, async () => {
  const { call, rec } = await setup();
  const a = await call('POST', '/api/ingest', { items: [rec('1a', 90, [[1200, false]])] });
  assert.equal(a.body.sessions.length, 1);
  // second piece cut by a battery bump (no end time), 5 minutes after the first ended
  const b = await call('POST', '/api/ingest', { items: [rec('1b', 65, [[900, false]], { open: true })] });
  assert.equal(b.body.sessions.length, 1, JSON.stringify(b.body).slice(0, 300));
  assert.equal(b.body.sessions[0].id, a.body.sessions[0].id);
  assert.equal(b.body.sessions[0].endMs, PHONE_NOW - 50 * 60000);

  // recorded on an older boot with a reset clock: kept, time unknown
  const u = await call('POST', '/api/ingest', { items: [rec('9', 600, [[900, false]], { boot: 1 })] });
  assert.equal(u.body.sessions.length, 1, JSON.stringify(u.body).slice(0, 300));
  assert.equal(u.body.sessions[0].timeUnknown, true);
  assert.equal(u.body.sessions[0].startMs, null);
  assert.equal(u.body.sessions[0].metrics.minutes, 15);
  const p = await call('PATCH', `/api/sessions/${u.body.sessions[0].id}`, { tefillah: 'maariv' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.session.tefillah, 'Maariv');

  const re = await call('POST', '/api/reprocess', {});
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(re.body.failed, 0);
  const st = await call('GET', '/api/state');
  assert.equal(st.body.sessions.length, 2);
  assert.equal(st.body.sessions.find((s) => s.timeUnknown).tefillah, 'Maariv');
  assert.ok(!JSON.stringify(st.body).includes('NaN'));
});

test('real core: placing a mark for another tefillah from the stored posInput works', { skip }, async () => {
  const { core, call, rec } = await setup();
  const r = await call('POST', '/api/ingest', { items: [rec('1a', 60, [[1500, false], [300, true], [600, false]])] });
  const s = r.body.sessions[0];
  for (const tef of core.TEFILLOS) {
    const pos = core.estimatePosition({ ...s.detect.posInput, tefillah: tef, startPoint: core.DEFAULT_START[tef], markSec: 1000 });
    assert.ok(pos && typeof pos.section === 'string', `${tef}: ${JSON.stringify(pos)}`);
  }
});
