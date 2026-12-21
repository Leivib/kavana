// Worker API tests: real SQL (schema.sql on node:sqlite), stand-in core/ (stub-core.mjs).
// Run from the project folder: node --test worker/test/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/app.js';
import { FakeD1 } from './helpers/fake-d1.mjs';
import { stubCore, encodeFake, calls } from './helpers/stub-core.mjs';

const KEY = 'test-key-123';
const MIN = 60;
// Phone time at sync: 2026-12-20 14:00 UTC = 9:00 in New York.
const PHONE_NOW = Date.UTC(2026, 11, 20, 14, 0);
// The pen's clock reset (it thinks it's 1970); it has been up 1,000,000 s on boot 3.
const HELLO = { fw: '1.0.0', now: 1_000_000, boot: 3, bat: 90, free: 30000, rec: false, s: [] };
const penSec = (msAgo) => HELLO.now - msAgo / 1000;

let env;
beforeEach(() => {
  env = { DB: new FakeD1(), KAVANA_KEY: KEY };
  calls.process.length = 0;
  calls.position.length = 0;
  calls.failSid = null;
});

async function call(method, path, body, { key = KEY, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  if (key) h.Authorization = `Bearer ${key}`;
  let payload;
  if (body !== undefined) {
    payload = raw ? body : JSON.stringify(body);
    if (!h['Content-Type']) h['Content-Type'] = raw ? 'text/plain' : 'application/json';
  }
  const res = await handle(new Request(`https://api.test${path}`, { method, headers: h, body: payload }), env, stubCore);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

// A recording on the pen: starts `agoMin` minutes before sync and lasts `lenMin` minutes.
function rec(sid, agoMin, lenMin, data = {}, { boot = 3, hello = HELLO, phoneNowMs = PHONE_NOW, open = false } = {}) {
  const t0 = penSec(agoMin * 60000);
  const dur = Math.round(lenMin * MIN);
  const b64 = encodeFake({ dur, lineReturns: [10, 20, 30], marks: [], drifts: [], ...data });
  return {
    meta: { sid, boot, t0, t1: open ? null : t0 + dur, first: t0, last: open ? null : t0 + dur, why: 'auto', fw: '1.0.0', n: 1 },
    chunksB64: [b64],
    hello,
    phoneNowMs,
  };
}

const ingest = (items) => call('POST', '/api/ingest', { items });

test('health needs no key; everything else does, with plain-English errors', async () => {
  const h = await call('GET', '/api/health', undefined, { key: null });
  assert.equal(h.status, 200);
  assert.equal(h.body.keySet, true);
  const none = await call('GET', '/api/state', undefined, { key: null });
  assert.equal(none.status, 401);
  assert.match(none.body.error, /Missing key/);
  const wrong = await call('GET', '/api/state', undefined, { key: 'nope' });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body.error, /not right/);
  assert.equal((await call('GET', '/api/state')).status, 200);
  const res = await handle(new Request('https://api.test/api/state', { headers: { Authorization: 'Bearer x' } }), { DB: env.DB }, stubCore);
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /KAVANA_KEY/);
});

test('CORS: preflight and responses allow the Pages site and the Android WebView', async () => {
  for (const origin of ['https://kavana.pages.dev', 'https://localhost', 'capacitor://localhost']) {
    const pre = await handle(
      new Request('https://api.test/api/ingest', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' },
      }),
      env,
      stubCore
    );
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('Access-Control-Allow-Origin'), origin);
    assert.match(pre.headers.get('Access-Control-Allow-Headers'), /Authorization/);
    assert.match(pre.headers.get('Access-Control-Allow-Methods'), /PATCH/);
  }
  const err = await call('GET', '/api/state', undefined, { key: 'bad', headers: { Origin: 'capacitor://localhost' } });
  assert.equal(err.headers.get('Access-Control-Allow-Origin'), 'capacitor://localhost');
});

test('bad input gets a clear message, not a crash', async () => {
  const res = await handle(
    new Request('https://api.test/api/ingest', { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: '{oops' }),
    env,
    stubCore
  );
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not valid JSON/);
  assert.equal((await call('POST', '/api/ingest', { items: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/ingest', { items: [{ meta: {} }] })).status, 400);
  const noHello = rec('1a', 60, 30);
  delete noHello.hello;
  const nh = await ingest([noHello]);
  assert.equal(nh.status, 400);
  assert.match(nh.body.error, /hello/);
  const noBoot = rec('1a', 60, 30);
  delete noBoot.meta.boot;
  assert.equal((await ingest([noBoot])).status, 400);
  const nf = await call('GET', '/api/nothing-here');
  assert.equal(nf.status, 404);
  assert.match(nf.body.error, /doesn't know/);
  assert.equal((await call('GET', '/api/raw/%E0%A4%A')).status, 400);
  assert.equal((await call('PATCH', '/api/sessions/nope', { feeling: 3 })).status, 404);
});

test('ingest: fixes the clock, runs the pipeline with settings, stores raw + results', async () => {
  await call('PUT', '/api/settings', { tz: 'America/New_York', lat: 40.7, lon: -74 });
  const r = await ingest([rec('1a', 60, 35, { marks: [300, 900], drifts: [{ t0: 100, t1: 160 }] })]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.added, 1);
  assert.equal(r.body.sessions.length, 1);
  assert.equal(calls.process[0].settings.lat, 40.7);
  const s = r.body.sessions[0];
  assert.equal(s.id, 'p-3-1a');
  assert.equal(s.source, 'pen');
  assert.equal(s.startMs, PHONE_NOW - 60 * 60000); // clock fixed using the hello
  assert.equal(s.endMs, PHONE_NOW - 25 * 60000);
  assert.equal(s.tefillah, 'Shacharis'); // 8:00 New York
  assert.equal(s.timeUnknown, false);
  assert.equal(s.metrics.minutes, 35);
  assert.equal(s.minutes, 35);
  assert.equal(s.metrics.marks, 2);
  assert.equal(s.metrics.focusPct, null); // NaN from core became null
  assert.equal(s.detect.raw.tapsAccepted, 2);
  assert.equal(s.detect.drifts[0].t0, 100);
  assert.equal(s.detect.posInput.duration, 35 * 60);
  assert.equal(s.detect.posInput.baseMs, s.startMs);

  assert.equal(r.body.marks.length, 2);
  const m = r.body.marks[0];
  assert.equal(m.tMs, s.startMs + 300000);
  assert.equal(m.tSec, 300);
  assert.equal(m.sectionGuess, 'ashrei');
  assert.equal(m.confidence, 0.6);
  assert.equal(m.level, 'medium');
  assert.equal(m.confirmed, false);

  const raw = await call('GET', `/api/raw/${s.id}`);
  assert.equal(raw.body.logs.length, 1);
  assert.equal(raw.body.logs[0].sid, '1a');
  assert.equal(raw.body.logs[0].hello.boot, 3);
  assert.equal(raw.body.logs[0].chunksB64.length, 1);
});

test('the older upload shape (one shared pen.hello + phoneNowMs) still works', async () => {
  const it = rec('1a', 60, 30);
  delete it.hello;
  delete it.phoneNowMs;
  const r = await call('POST', '/api/ingest', { pen: { hello: HELLO }, phoneNowMs: PHONE_NOW, items: [it] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sessions[0].startMs, PHONE_NOW - 60 * 60000);
});

test('ingest is idempotent: the same recording twice never duplicates', async () => {
  const item = rec('1a', 60, 35, { marks: [300] });
  await ingest([item]);
  const again = await ingest([item]);
  assert.equal(again.body.added, 0);
  assert.equal(again.body.duplicates, 1);
  const st = await call('GET', '/api/state');
  assert.equal(st.body.sessions.length, 1);
  assert.equal(st.body.marks.length, 1);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM raw_logs').first('n'), 1);
});

test('a new or wiped pen repeating boot + session id is a new recording, not a duplicate', async () => {
  await ingest([rec('1', 300, 20)]);
  const r = await ingest([rec('1', 60, 20)]); // same boot 3 and sid "1", different start
  assert.equal(r.body.added, 1);
  assert.equal((await call('GET', '/api/state')).body.sessions.length, 2);
});

test('battery bump: recording with no end time (t1/last null) still becomes a session', async () => {
  const r = await ingest([rec('1a', 60, 40, {}, { open: true })]);
  assert.equal(r.body.sessions.length, 1);
  assert.equal(r.body.sessions[0].endMs, PHONE_NOW - 20 * 60000);
  const row = await env.DB.prepare('SELECT end_ms FROM raw_logs').first();
  assert.equal(row.end_ms, PHONE_NOW - 20 * 60000); // length taken from the data
});

test('a failed processing is retried on the next upload instead of being stuck', async () => {
  const item = rec('1a', 60, 30);
  calls.failSid = item.meta.t0;
  const r = await ingest([item]);
  assert.equal(r.status, 200);
  assert.equal(r.body.failed, 1);
  assert.equal(r.body.sessions.length, 0);
  const row = await env.DB.prepare('SELECT error, session_id FROM raw_logs').first();
  assert.match(row.error, /broken/);
  calls.failSid = null;
  const again = await ingest([item]);
  assert.equal(again.body.duplicates, 1);
  assert.equal(again.body.sessions.length, 1);
  assert.equal((await env.DB.prepare('SELECT error FROM raw_logs').first()).error, null);
});

test('one broken recording does not stop the others in the same upload', async () => {
  const bad = rec('1a', 120, 30);
  calls.failSid = bad.meta.t0;
  const r = await ingest([bad, rec('1b', 40, 30)]);
  assert.equal(r.body.failed, 1);
  assert.equal(r.body.sessions.length, 1);
});

test('recordings < 10 min apart merge into one session, also across uploads, keeping user choices', async () => {
  const a = await ingest([rec('1a', 90, 20, { marks: [60] })]);
  const id = a.body.sessions[0].id;
  await call('PATCH', `/api/sessions/${id}`, { feeling: 4 });
  await call('POST', '/api/checkins', { sessionId: id, minyan: true, bedBefore11: false, phoneBefore: true });
  await call('PATCH', `/api/marks/${a.body.marks[0].id}`, { section: 'hodu' });

  const b = await ingest([rec('1b', 65, 15, { marks: [30] })]); // 5 min after the first ended
  assert.equal(b.body.sessions.length, 1);
  const s = b.body.sessions[0];
  assert.equal(s.id, id);
  assert.equal(s.startMs, PHONE_NOW - 90 * 60000);
  assert.equal(s.endMs, PHONE_NOW - 50 * 60000);
  assert.equal(s.feeling, 4);
  assert.equal(s.detect.parts.length, 2);
  assert.equal(s.metrics.marks, 2);
  assert.equal(b.body.marks.find((m) => m.confirmed).section, 'hodu');

  const st = await call('GET', '/api/state');
  assert.equal(st.body.sessions.length, 1);
  assert.equal(st.body.checkins[0].minyan, true);
  assert.equal(st.body.checkins[0].bedBefore11, false);

  const c = await ingest([rec('1c', 35, 10)]); // 15 minutes later: separate
  assert.notEqual(c.body.sessions[0].id, id);
  assert.equal((await call('GET', '/api/state')).body.sessions.length, 2);
});

test('?since= sync: merged sessions keep their id, marks lists are complete', async () => {
  const b = await ingest([rec('1b', 65, 15, { marks: [30] })]);
  const since = (await call('GET', '/api/state')).body.serverNowMs;
  const a = await ingest([rec('1a', 90, 20, { marks: [60] })]);
  assert.equal(a.body.sessions[0].id, b.body.sessions[0].id);
  const later = await call('GET', `/api/state?since=${since}`);
  assert.equal(later.body.sessions.length, 1);
  assert.equal(later.body.marks.length, 2);
  assert.deepEqual(later.body.removedSessionIds, []);
});

test('a session absorbed into another is reported as removed, and its choices carry over', async () => {
  const r = await ingest([rec('1a', 100, 20), rec('1c', 69, 20)]); // 11 min apart
  assert.equal(r.body.sessions.length, 2);
  const later = r.body.sessions[1].id;
  await call('PATCH', `/api/sessions/${later}`, { feeling: 2, excluded: true });
  const since = (await call('GET', '/api/state')).body.serverNowMs;
  const j = await ingest([rec('1b', 78, 5)]); // fills the gap: one session now
  assert.equal(j.body.sessions.length, 1);
  assert.equal(j.body.sessions[0].feeling, 2);
  assert.equal(j.body.sessions[0].excluded, true);
  const st = await call('GET', `/api/state?since=${since}`);
  assert.deepEqual(st.body.removedSessionIds, [later]);
});

test('sessions under 2 minutes (after merging) are dropped but their raw data is kept', async () => {
  const r = await ingest([rec('2a', 120, 1.5)]);
  assert.equal(r.body.sessions.length, 0);
  assert.equal(r.body.dropped, 1);
  assert.equal((await env.DB.prepare('SELECT session_id FROM raw_logs').first()).session_id, null);
  const r2 = await ingest([rec('2b', 115.5, 1.5)]); // 3 minutes later: together long enough
  assert.equal(r2.body.sessions.length, 1);
  assert.equal(r2.body.sessions[0].detect.parts.length, 2);
  assert.equal(r2.body.sessions[0].startMs, PHONE_NOW - 120 * 60000);
});

test('unknown time (rebooted with a reset clock) keeps the session, flags it, never invents a time', async () => {
  const r = await ingest([rec('1a', 60, 20, { marks: [100] }, { boot: 2 })]);
  assert.equal(r.body.sessions.length, 1);
  const s = r.body.sessions[0];
  assert.equal(s.timeUnknown, true);
  assert.equal(s.startMs, null);
  assert.equal(s.endMs, null);
  assert.equal(s.tefillah, null);
  assert.equal(s.metrics.minutes, 20);
  assert.equal(r.body.marks[0].tMs, 100000); // ms since it began
  assert.equal(r.body.marks[0].sectionGuess, null);
  const p = await call('PATCH', `/api/sessions/${s.id}`, { tefillah: 'mincha' });
  assert.equal(p.body.session.tefillah, 'Mincha');
  assert.equal(p.body.marks[0].sectionGuess, 'ashrei-mincha');
  assert.equal(calls.position.at(-1).markSec, 100);
  assert.equal(calls.position.at(-1).startPoint, 'ashrei');
});

test('PATCH session: exclude, delete, feeling, tefillah (re-places unconfirmed marks), label', async () => {
  const r = await ingest([rec('1a', 60, 30, { marks: [100, 200] })]);
  const id = r.body.sessions[0].id;
  await call('PATCH', `/api/marks/${r.body.marks[0].id}`, { section: 'hodu', confirmed: true });
  const bad = await call('PATCH', `/api/sessions/${id}`, { feeling: 9 });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /1 to 5/);
  assert.equal((await call('PATCH', `/api/sessions/${id}`, { tefillah: 'musaf' })).status, 400);
  assert.equal((await call('PATCH', `/api/sessions/${id}`, { label: { lines: 'many' } })).status, 400);

  const p = await call('PATCH', `/api/sessions/${id}`, { excluded: true, feeling: 2, tefillah: 'Mincha', label: { minutes: 35, marks: 2, lines: 120, where: 'around Ashrei' } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.session.excluded, true);
  assert.equal(p.body.session.tefillahByUser, true);
  assert.deepEqual(p.body.session.label, { minutes: 35, marks: 2, lines: 120, where: 'around Ashrei' });
  const [m1, m2] = p.body.marks;
  assert.equal(m1.section, 'hodu');
  assert.equal(m1.sectionGuess, 'ashrei'); // confirmed one untouched
  assert.equal(m2.sectionGuess, 'ashrei-mincha');

  // the user's tefillah survives re-processing, and marks are placed for it
  await call('POST', '/api/reprocess', {});
  const st = await call('GET', '/api/state');
  assert.equal(st.body.sessions[0].tefillah, 'Mincha');
  assert.equal(st.body.marks.find((m) => !m.confirmed).sectionGuess, 'ashrei-mincha');

  const d = await call('PATCH', `/api/sessions/${id}`, { deleted: true });
  assert.equal(d.body.session.deleted, true);
});

test('confirming a mark re-learns the personal timeline and saves it', async () => {
  const r = await ingest([rec('1a', 60, 30, { marks: [100] })]);
  const c = await call('PATCH', `/api/marks/${r.body.marks[0].id}`, { section: 'hodu' });
  assert.equal(c.body.mark.confirmed, true);
  assert.deepEqual(c.body.timeline, { learnedFrom: 1 });
  const st = await call('GET', '/api/state');
  assert.deepEqual(st.body.settings.timeline, { learnedFrom: 1 });
  await ingest([rec('1b', 20, 10)]);
  assert.deepEqual(calls.process.at(-1).settings.timeline, { learnedFrom: 1 });
});

test('reprocess re-runs stored raw logs with current settings and keeps user choices', async () => {
  const r = await ingest([rec('1a', 60, 30, { marks: [100, 200] }), rec('1b', 20, 10)]);
  assert.equal(r.body.sessions.length, 2);
  const id = r.body.sessions[0].id;
  await call('PATCH', `/api/sessions/${id}`, { feeling: 5 });
  await call('PATCH', `/api/marks/${r.body.marks[0].id}`, { section: 'hodu' });
  await call('PUT', '/api/settings', { params: { dropMarks: true } });
  const re = await call('POST', '/api/reprocess', {});
  assert.equal(re.body.processed, 2);
  assert.equal(re.body.sessions, 2);
  assert.equal(re.body.nextOffset, null);
  assert.equal(calls.process.at(-1).settings.params.dropMarks, true);
  const st = await call('GET', '/api/state');
  const s = st.body.sessions.find((x) => x.id === id);
  assert.equal(s.metrics.marks, 0);
  assert.equal(s.feeling, 5);
  assert.equal(st.body.marks.length, 1); // the confirmed one is the user's truth and stays
  assert.equal(st.body.marks[0].section, 'hodu');
  await call('PUT', '/api/settings', { params: null });
  await call('POST', '/api/reprocess', {});
  const st2 = await call('GET', '/api/state');
  assert.equal(st2.body.marks.length, 2);
  assert.equal(st2.body.marks.filter((m) => m.confirmed && m.section === 'hodu').length, 1);
});

test('reprocess pages never split a session, and big pages stay under the D1 limit', async () => {
  await ingest([rec('1a', 200, 10), rec('1b', 185, 10), rec('1c', 100, 10), rec('1d', 50, 10)]);
  const p1 = await call('POST', '/api/reprocess', { limit: 1 });
  assert.equal(p1.body.processed, 2);
  assert.equal(p1.body.nextOffset, 2);
  const p2 = await call('POST', '/api/reprocess', { limit: 1, offset: 2 });
  assert.equal(p2.body.processed, 1);
  const p3 = await call('POST', '/api/reprocess', { limit: 1, offset: 3 });
  assert.equal(p3.body.nextOffset, null);
  assert.equal((await call('GET', '/api/state')).body.sessions.length, 3);

  // 120 recordings 3 minutes apart all merge into one session: lists longer than 100 ids
  const many = Array.from({ length: 120 }, (_, i) => rec(`m${i}`, 2000 - i * 3, 2));
  const big = await ingest(many);
  assert.equal(big.status, 200, JSON.stringify(big.body).slice(0, 300));
  assert.equal(big.body.sessions.length, 1);
  assert.equal(big.body.sessions[0].detect.parts.length, 120);
  const re = await call('POST', '/api/reprocess', { limit: 50 });
  assert.equal(re.status, 200, JSON.stringify(re.body).slice(0, 300));
});

test('battery log and pen status in /api/state', async () => {
  await ingest([rec('1a', 60, 30)]);
  const h2 = { ...HELLO, now: HELLO.now + 86400, bat: 88 };
  await ingest([rec('1b', 60, 30, {}, { hello: h2, phoneNowMs: PHONE_NOW + 86400000 })]);
  await ingest([rec('1b', 60, 30, {}, { hello: h2, phoneNowMs: PHONE_NOW + 86400000 })]); // re-upload: no new row
  const st = await call('GET', '/api/state');
  assert.equal(st.body.pen.last.bat, 88);
  assert.deepEqual(
    st.body.pen.batteryLog.map((b) => [b.ms, b.bat]),
    [
      [PHONE_NOW, 90],
      [PHONE_NOW + 86400000, 88],
    ]
  );
});

test('GET /api/labeled gives labeled sessions with their raw recordings in time order', async () => {
  const r = await ingest([rec('1b', 65, 15), rec('1a', 90, 20), rec('1c', 20, 10)]);
  const merged = r.body.sessions.find((s) => s.detect.parts.length === 2);
  await call('PATCH', `/api/sessions/${merged.id}`, { label: { minutes: 40, marks: 0, lines: 300, where: 'Hodu to Aleinu' } });
  const l = await call('GET', '/api/labeled');
  assert.equal(l.status, 200);
  assert.equal(l.body.sessions.length, 1);
  const s = l.body.sessions[0];
  assert.equal(s.label.lines, 300);
  assert.deepEqual(s.items.map((i) => i.meta.sid), ['1a', '1b']);
  assert.equal(s.items[0].hello.boot, 3);
  assert.equal(s.items[0].phoneNowMs, PHONE_NOW);
  assert.equal(typeof s.items[0].chunksB64[0], 'string');
  await call('PATCH', `/api/sessions/${merged.id}`, { deleted: true });
  assert.equal((await call('GET', '/api/labeled')).body.sessions.length, 0);
});

test('checkins, words, settings and ?since=', async () => {
  const r = await ingest([rec('1a', 60, 30)]);
  const id = r.body.sessions[0].id;
  assert.equal((await call('POST', '/api/checkins', { sessionId: 'nope' })).status, 404);
  const c = await call('POST', '/api/checkins', { sessionId: id, minyan: true });
  assert.equal(c.body.checkin.minyan, true);
  assert.equal(c.body.checkin.phoneBefore, null);

  const w = await call('POST', '/api/words', { hebrew: 'כַּוָּנָה', meaning: 'intention', sourceRef: 'Siddur' });
  const wid = w.body.id;
  assert.equal(w.body.word.id, wid);
  const q = await call('POST', '/api/words', { id: wid, hebrew: 'כַּוָּנָה', quizRight: 3, quizWrong: 1 });
  assert.equal(q.body.word.quizRight, 3);
  assert.equal(q.body.word.meaning, 'intention'); // left out = kept
  const q2 = await call('POST', '/api/words', { id: wid, hebrew: 'כַּוָּנָה', meaning: 'focus' });
  assert.equal(q2.body.word.quizRight, 3); // left out = kept
  assert.equal((await call('POST', '/api/words', { meaning: 'x' })).status, 400);

  const since = Date.now() + 1; // pretend we last synced just now
  const del = await call('DELETE', `/api/words/${wid}`);
  assert.equal(del.status, 200);
  assert.equal((await call('DELETE', '/api/words/missing')).status, 404);
  const later = await call('GET', `/api/state?since=${since - 2}`);
  assert.equal(later.body.words.length, 1);
  assert.equal(later.body.words[0].deleted, true);

  const s = await call('PUT', '/api/settings', { startPoints: { Shacharis: 'hodu' }, calibration: { lines: 10 } });
  assert.equal(s.body.settings.startPoints.Shacharis, 'hodu');
  assert.equal((await call('PUT', '/api/settings', { color: 'red' })).status, 400);
  assert.deepEqual((await call('GET', '/api/state')).body.calibration, { lines: 10 });
  assert.equal((await call('GET', '/api/state?since=abc')).status, 400);
});

test('CSV import from the old app: idempotent, only trusted numbers kept', async () => {
  const csv =
    'date_et,tefillah,start_time,end_time,duration_min,concentration,marks,lines_per_min\n' +
    '2026-11-01,Shacharis,7:30,8:05,35,4,15,62\n' +
    '2026-11-01,mincha,"1:40 PM",13:52,,3,2,40\n' +
    '2026-07-02,Maariv,21:00,21:10,10,,,\n';
  const r = await call('POST', '/api/import/csv', csv, { raw: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.imported, 3);
  const again = await call('POST', '/api/import/csv', { csv });
  assert.equal(again.body.imported, 0);
  assert.equal(again.body.skipped, 3);
  const st = await call('GET', '/api/state');
  const byTef = Object.fromEntries(st.body.sessions.map((s) => [s.tefillah, s]));
  const sh = byTef.Shacharis;
  assert.equal(sh.source, 'csv');
  assert.equal(sh.startMs, Date.UTC(2026, 10, 1, 12, 30)); // 7:30 New York (EST) = 12:30 UTC
  assert.equal(sh.feeling, 4); // concentration 1-5 stays a feeling, never a %
  assert.deepEqual(sh.metrics, { minutes: 35 }); // old marks / lines a minute are not trusted
  assert.equal(sh.detect.legacy.lines_per_min, '62');
  assert.equal(byTef.Mincha.metrics.minutes, 12);
  assert.equal(byTef.Mincha.startMs, Date.UTC(2026, 10, 1, 18, 40));
  assert.equal(byTef.Maariv.startMs, Date.UTC(2026, 6, 3, 1, 0)); // summer time (EDT)
  assert.equal(byTef.Maariv.feeling, null);
  assert.equal((await call('POST', '/api/import/csv', '', { raw: true })).status, 400);
  const nodate = await call('POST', '/api/import/csv', 'a,b\n1,2\n', { raw: true });
  assert.equal(nodate.status, 400);
  assert.match(nodate.body.error, /date/);
});

test('batch is all-or-nothing like D1', async () => {
  const db = env.DB;
  await assert.rejects(
    db.batch([db.prepare("INSERT INTO settings (k, v_json) VALUES ('a', '1')"), db.prepare("INSERT INTO settings (k, v_json) VALUES ('a', '2')")])
  );
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM settings').first('n'), 0);
});

test('a recording that looks wrong is not scored until the user says so, and their choice wins', async () => {
  const r = await ingest([rec('1a', 60, 20, { odd: true })]);
  const s = r.body.sessions[0];
  assert.equal(s.suspect !== null, true);
  assert.equal(s.excluded, true, 'odd-looking: not scored');
  assert.equal(s.excludedByUser, false);
  const p = await call('PATCH', `/api/sessions/${s.id}`, { excluded: false }); // "It was davening, score it"
  assert.equal(p.body.session.excluded, false);
  // a later piece merges in: the user's "score it" still wins
  const j = await ingest([rec('1b', 38, 5, { odd: true })]);
  assert.equal(j.body.sessions.length, 1);
  assert.equal(j.body.sessions[0].excluded, false);
  // and "don't count" is still the user's
  const q = await call('PATCH', `/api/sessions/${s.id}`, { excluded: true });
  assert.equal(q.body.session.excludedByUser, true);
});

test('a normal recording is scored', async () => {
  const r = await ingest([rec('1a', 60, 20)]);
  assert.equal(r.body.sessions[0].excluded, false);
});
