// Kavana API: all the request handling. It does not import core/ itself; the shared
// logic is passed in as `core` (see index.js), so tests can swap in stand-ins.
//
// core must provide (docs/SPEC.md section 2):
//   processPenItems                       core/process.js  (decode -> fix clock -> merge -> detect -> place marks -> metrics)
//   decodeChunks                          core/format.js
//   fixClock, guessTefillah               core/sessions.js
//   estimatePosition, learnTimeline       core/position.js
//   DEFAULT_START, TEFILLOS               core/siddur.js
//   parseOldCsv                           core/csvimport.js
//
// Times: everything stored is ms since 1970 UTC, except for sessions whose time is unknown
// (pen rebooted twice with a reset clock): their mark times are ms since the recording began.

const MINUTE = 60000;
const MERGE_GAP_MIN = 10; // sessions less than 10 minutes apart become one
const MIN_SESSION_MIN = 2; // after merging, drop sessions shorter than 2 minutes
const DEFAULT_CHUNK_SIZE = 2048; // pen data chunks are pre-allocated 2048 bytes (SPEC 3)
const SETTING_KEYS = ['startPoints', 'params', 'timeline', 'tz', 'lat', 'lon', 'calibration'];
const MAX_BIND = 90; // D1 allows at most 100 bound values per query
const SINCE_MARGIN_MS = 30000; // ?since= overlap, so a write finishing during a read is not missed

// ---------------------------------------------------------------- HTTP helpers

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function corsHeaders(request) {
  // Any origin may call us (Cloudflare Pages, the Android WebView at https://localhost or
  // capacitor://localhost, a laptop for tuning). Safety comes from the Bearer key, not
  // from the origin, and we never use cookies.
  const origin = request.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(request) },
  });
}

function errorResponse(request, status, message) {
  return json(request, { ok: false, error: message }, status);
}

async function readJson(request) {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON.');
  }
}

// Constant-time key check: hash both sides to the same length, then compare every byte.
async function keyMatches(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function checkAuth(request, env) {
  if (!env.KAVANA_KEY) {
    throw new HttpError(500, 'The server has no KAVANA_KEY secret yet. See "Set your personal key" in worker/README.md.');
  }
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) throw new HttpError(401, 'Missing key. Open Settings in the app and paste your Kavana key.');
  if (!(await keyMatches(m[1].trim(), String(env.KAVANA_KEY)))) {
    throw new HttpError(401, 'That key is not right. Check the Kavana key in the app settings.');
  }
}

// ---------------------------------------------------------------- small utils

const now = () => Date.now();

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const bool01 = (v) => (v ? 1 : 0);

function triState(v) {
  // yes/no question: true -> 1, false -> 0, missing -> null
  if (v === undefined || v === null) return null;
  return v ? 1 : 0;
}

function parseJson(text, fallback = null) {
  if (text === null || text === undefined) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// Replace NaN / Infinity anywhere in a result with null, so the app never shows "NaN".
function clean(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = clean(x);
    return out;
  }
  return v === undefined ? null : v;
}

function b64ToBytes(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

const placeholders = (n) => new Array(n).fill('?').join(',');

function chunkList(list, size = MAX_BIND) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// SELECT ... WHERE col IN (ids), split so no query binds more than D1 allows.
async function selectIn(db, sqlBefore, ids, sqlAfter = '') {
  const rows = [];
  for (const part of chunkList(ids)) {
    const { results } = await db.prepare(`${sqlBefore} (${placeholders(part.length)}) ${sqlAfter}`).bind(...part).all();
    rows.push(...results);
  }
  return rows;
}
function stmtsIn(db, sqlBefore, ids, extraFirst = []) {
  return chunkList(ids, MAX_BIND - extraFirst.length).map((part) =>
    db.prepare(`${sqlBefore} (${placeholders(part.length)})`).bind(...extraFirst, ...part)
  );
}

// "shacharis" / "SHACHARIS" -> the spelling core uses ("Shacharis"); unknown -> undefined.
function canonTefillah(core, t) {
  if (t === null) return null;
  if (typeof t !== 'string') return undefined;
  return (core.TEFILLOS || []).find((x) => x.toLowerCase() === t.trim().toLowerCase());
}

function startPointFor(core, settings, tefillah) {
  if (!tefillah) return undefined;
  return (settings.startPoints && settings.startPoints[tefillah]) || (core.DEFAULT_START && core.DEFAULT_START[tefillah]) || undefined;
}

// ---------------------------------------------------------------- settings

async function loadSettings(db) {
  const { results } = await db.prepare('SELECT k, v_json FROM settings').all();
  const out = {};
  for (const r of results) out[r.k] = parseJson(r.v_json);
  return out;
}

// Personal timeline: the one saved in settings, else learned from confirmed marks.
async function loadTimeline(db, core, settings) {
  if (settings.timeline) return settings.timeline;
  const { results } = await db
    .prepare(
      `SELECT m.section, m.t_sec, m.duration_sec, s.tefillah FROM marks m
       JOIN sessions s ON s.id = m.session_id
       WHERE m.confirmed = 1 AND m.section IS NOT NULL AND m.t_sec IS NOT NULL AND m.duration_sec > 0
         AND s.tefillah IS NOT NULL AND s.deleted = 0`
    )
    .all();
  if (!results.length) return undefined;
  try {
    const confirmed = results.map((r) => ({ tefillah: r.tefillah, section: r.section, markSec: r.t_sec, duration: r.duration_sec }));
    return core.learnTimeline(confirmed) ?? undefined;
  } catch {
    return undefined;
  }
}

async function processingContext(env, core) {
  const settings = await loadSettings(env.DB);
  const timeline = await loadTimeline(env.DB, core, settings);
  // what core/process.js reads: {params, startPoints, timeline, tz, lat, lon}
  return { settings, timeline, coreSettings: { ...settings, timeline } };
}

// ---------------------------------------------------------------- pen recordings

function splitChunks(bytes, chunkSize) {
  if (bytes.length <= chunkSize || bytes.length % chunkSize !== 0) return [bytes];
  const out = [];
  for (let i = 0; i < bytes.length; i += chunkSize) out.push(bytes.subarray(i, i + chunkSize));
  return out;
}

function rowChunks(core, row) {
  if (row.chunks_json) return parseJson(row.chunks_json, []).map(b64ToBytes);
  return splitChunks(b64ToBytes(row.bytes_b64), num(core.CHUNK_SIZE) ?? DEFAULT_CHUNK_SIZE);
}

// A stored raw log as a core/process.js item. meta.sid is replaced by the row id, so the
// "boot:sid" keys core returns (penKeys) point at exactly one stored row, even if a new or
// wiped pen ever repeats a boot number and session id.
function rowItem(core, row, { fakeClock = false } = {}) {
  const meta = { ...parseJson(row.meta_json, {}), sid: String(row.id) };
  let hello = parseJson(row.hello_json);
  let phoneNowMs = row.phone_now_ms;
  if (fakeClock) {
    // Time unknown: run it on a made-up clock where the recording starts at 0 ms, so we
    // still get lines, marks and scores. Its times are then "ms since it began".
    hello = { boot: meta.boot, now: meta.t0 };
    phoneNowMs = 0;
  }
  return { meta, hello, phoneNowMs, chunks: rowChunks(core, row) };
}
const keyRowId = (key) => Number(String(key).split(':').pop());

// processPenItems, but one broken recording can't stop the rest: on an error, find the
// recordings that fail on their own, note the error on them, and run without them.
function processSafe(core, items, coreSettings) {
  try {
    return { res: core.processPenItems(items, coreSettings), failed: [] };
  } catch (e) {
    const failed = [];
    const good = [];
    for (const it of items) {
      try {
        core.processPenItems([it], coreSettings);
        good.push(it);
      } catch (err) {
        failed.push({ rowId: Number(it.meta.sid), error: String((err && err.message) || err) });
      }
    }
    if (!failed.length) throw e; // fails only together: report it
    const res = good.length ? core.processPenItems(good, coreSettings) : { sessions: [], dropped: [], unknownTime: [] };
    return { res, failed };
  }
}

// Rebuild what core/process.js needs to place a mark (its "posInput"), so marks can be
// placed again later for a different tefillah (Change tefillah, or a time-unknown session).
// Mirrors core/process.js buildSession: merged timeline from the earliest t0, active window
// = first to last movement, stills = still runs >= 5 s inside the window, times in seconds
// from the window start.
function positionBase(core, items, s, settings, timeline) {
  if (s.posInput) return s.posInput; // if core ever returns it, use it as-is
  let base = Infinity;
  const parts = items.map((it) => {
    const clock = core.fixClock(it.meta, it.hello, it.phoneNowMs);
    const t0ms = it.meta.t0 * 1000 + (clock.offsetMs || 0);
    base = Math.min(base, t0ms);
    return { t0ms, dec: core.decodeChunks(it.chunks, { sum: it.meta.sum || 1 }) };
  });
  const still = [];
  for (const p of parts) {
    const off = Math.round((p.t0ms - base) / 1000);
    p.dec.seconds.forEach((x, k) => {
      still[off + k] = Boolean(x.still);
    });
  }
  for (let i = 0; i < still.length; i++) if (still[i] === undefined) still[i] = true;
  let W = -1;
  let E = -1;
  still.forEach((st, i) => {
    if (!st) {
      if (W < 0) W = i;
      E = i + 1;
    }
  });
  if (W < 0) W = E = 0;
  const stills = [];
  let rs = null;
  for (let i = 0; i <= still.length; i++) {
    const st = i < still.length && still[i];
    if (st && rs === null) rs = i;
    if (!st && rs !== null) {
      if (i - rs >= 5 && rs >= W && i <= E) stills.push({ t0: rs - W, t1: i - W });
      rs = null;
    }
  }
  return {
    startPoint: undefined,
    dateMs: s.startMs,
    tz: settings.tz,
    duration: E - W,
    lineReturns: s.lineReturns || [],
    stills,
    drifts: (s.drifts || []).map((d) => ({ t0: d.t0, t1: d.t1 })),
    baseMs: base + W * 1000, // clock time of "second 0" of this session's relative times
  };
}

function placeMark(core, posInput, settings, timeline, tefillah, markSec) {
  if (!tefillah || !posInput) return null;
  try {
    return clean(
      core.estimatePosition({
        ...posInput,
        tefillah,
        startPoint: startPointFor(core, settings, tefillah),
        timeline,
        markSec,
      })
    );
  } catch {
    return null;
  }
}

// Remember that a session was removed, so devices syncing with ?since= drop it too.
function tombstone(db, id, t) {
  return db
    .prepare(
      "INSERT INTO tombstones (kind, id, deleted_ms) VALUES ('session', ?, ?) ON CONFLICT(kind, id) DO UPDATE SET deleted_ms = excluded.deleted_ms"
    )
    .bind(id, t);
}

// Re-build the sessions made from these raw logs (and only these). Keeps the user's
// choices: tefillah picked, don't count, deleted, feeling, check-ins, confirmed marks.
async function rebuild(env, core, logs, ctx) {
  const db = env.DB;
  const t = now();
  const { settings, timeline, coreSettings } = ctx;
  const rowsById = new Map(logs.map((l) => [l.id, l]));
  const touchedIds = new Set(logs.map((l) => l.session_id).filter(Boolean));
  const failures = [];

  // 1. Run the shared pipeline. Known-time recordings all together (so they can merge);
  //    time-unknown ones each on their own made-up clock.
  const built = []; // {s, rowIds, timeUnknown, items}
  const known = logs.filter((l) => !l.time_unknown);
  const unknown = logs.filter((l) => l.time_unknown);
  if (known.length) {
    const items = known.map((l) => rowItem(core, l));
    const { res, failed } = processSafe(core, items, coreSettings);
    failures.push(...failed);
    const itemById = new Map(items.map((it) => [Number(it.meta.sid), it]));
    for (const s of res.sessions || []) {
      const rowIds = (s.penKeys || []).map(keyRowId).filter((id) => rowsById.has(id));
      if (!rowIds.length) continue;
      built.push({ s, rowIds, timeUnknown: false, items: rowIds.map((id) => itemById.get(id)) });
    }
  }
  for (const l of unknown) {
    const item = rowItem(core, l, { fakeClock: true });
    const { res, failed } = processSafe(core, [item], coreSettings);
    failures.push(...failed);
    for (const s of res.sessions || []) built.push({ s, rowIds: [l.id], timeUnknown: true, items: [item] });
  }

  // 2. Write each session.
  const claimed = new Set();
  const written = [];
  const inSession = new Set();
  for (const b of built) {
    const { s } = b;
    b.rowIds.forEach((id) => inSession.add(id));
    const parts = b.rowIds.map((id) => rowsById.get(id)).sort((x, y) => (x.start_ms ?? 0) - (y.start_ms ?? 0) || x.id - y.id);
    const oldIds = [...new Set(parts.map((p) => p.session_id).filter(Boolean))];
    const oldRows = oldIds.length ? await selectIn(db, 'SELECT * FROM sessions WHERE id IN', oldIds) : [];
    oldRows.sort((x, y) => (x.start_ms ?? 0) - (y.start_ms ?? 0));

    // Reuse the earliest existing session (its id and the user's choices). Never let two
    // sessions in one rebuild claim the same id.
    const first = parts[0];
    const survivor = oldRows.find((r) => !claimed.has(r.id)) || null;
    let id = survivor ? survivor.id : `p-${first.pen_boot}-${first.pen_sid}`;
    if (!survivor) {
      // A fresh id must not land on someone else's session (e.g. a wiped pen repeating
      // boot + sid, or a session from another group in this rebuild).
      const taken = claimed.has(id) || (await db.prepare('SELECT 1 AS x FROM sessions WHERE id = ?').bind(id).first());
      if (taken) id = `p-${first.pen_boot}-${first.pen_sid}-${first.id}`;
    }
    claimed.add(id);
    const absorbed = oldRows.filter((r) => r.id !== id && !claimed.has(r.id));
    absorbed.forEach((r) => claimed.add(r.id));

    // The user's choices, from the survivor, filled in from sessions merged into it.
    const all = [survivor, ...absorbed].filter(Boolean);
    const userTef = all.find((r) => r.tefillah_user);
    const pick = (k) => {
      const r = all.find((x) => x[k] !== null && x[k] !== undefined);
      return r ? r[k] : null;
    };
    const coreTef = b.timeUnknown ? null : canonTefillah(core, s.tefillah) ?? null;
    const tefillah = userTef ? userTef.tefillah : coreTef;
    // the user's own choice only: 1 = don't count, -1 = score it even if it looks odd, 0 = not decided
    const excluded = all.some((r) => r.excluded === 1) ? 1 : all.some((r) => r.excluded === -1) ? -1 : 0;
    const deleted = all.length && all.every((r) => r.deleted) ? 1 : 0;
    const feeling = pick('feeling');

    const posInput = clean(positionBase(core, b.items, s, settings, timeline));
    // no real date: don't let a made-up 1970 date pick Monday/Thursday sections
    if (b.timeUnknown && posInput) posInput.dateMs = null;
    const startMs = b.timeUnknown ? null : num(s.startMs);
    const endMs = b.timeUnknown ? null : num(s.endMs);
    const durationSec = posInput.duration;

    // Marks: core placed them for its own tefillah guess; place again if the user chose another.
    const allOld = [id, ...absorbed.map((r) => r.id)];
    const prevMarks = await selectIn(db, 'SELECT * FROM marks WHERE session_id IN', allOld);
    const usedPrev = new Set();
    const matchPrev = (ms) => {
      // the same mark found again (within 1.5 s) keeps its id and the user's answer
      let best = null;
      for (const m of prevMarks) {
        if (usedPrev.has(m.id) || Math.abs(m.t_ms - ms) > 1500) continue;
        if (!best || Math.abs(m.t_ms - ms) < Math.abs(best.t_ms - ms)) best = m;
      }
      if (best) usedPrev.add(best.id);
      return best;
    };
    const markStmts = [];
    const markTimes = new Set();
    const insertMark = (tMs, tSec, pos, prev) =>
      db
        .prepare(
          `INSERT INTO marks (id, session_id, t_ms, t_sec, duration_sec, section_guess, confidence, section, confirmed, guess_json, updated_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          `${id}-${tMs}`,
          id,
          tMs,
          num(tSec),
          num(durationSec),
          pos ? pos.section ?? null : null,
          pos ? num(pos.confidence) : null,
          prev ? prev.section : null,
          prev ? prev.confirmed : 0,
          JSON.stringify(pos ?? null),
          t
        );
    for (const m of s.marks || []) {
      const detected = num(m.tMs);
      if (detected === null) continue;
      const prev = matchPrev(Math.round(detected));
      const tMs = prev ? prev.t_ms : Math.round(detected);
      if (markTimes.has(tMs)) continue;
      markTimes.add(tMs);
      const pos =
        tefillah && tefillah === coreTef ? clean(m.position ?? null) : placeMark(core, posInput, settings, timeline, tefillah, m.tSec);
      markStmts.push(insertMark(tMs, m.tSec, pos, prev));
    }
    // Confirmed marks are the user's own ground truth: kept even if no longer detected.
    for (const m of prevMarks) {
      if (usedPrev.has(m.id) || !m.confirmed || markTimes.has(m.t_ms)) continue;
      markTimes.add(m.t_ms);
      markStmts.push(
        db
          .prepare(
            `INSERT INTO marks (id, session_id, t_ms, t_sec, duration_sec, section_guess, confidence, section, confirmed, guess_json, updated_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
          )
          .bind(`${id}-${m.t_ms}`, id, m.t_ms, m.t_sec, m.duration_sec, m.section_guess, m.confidence, m.section, m.guess_json, t)
      );
    }

    const drifts = (s.drifts || []).map((d) => ({
      ...d,
      position: tefillah === coreTef ? d.position ?? null : placeMark(core, posInput, settings, timeline, tefillah, (d.t0 + d.t1) / 2),
    }));
    const detectStore = clean({
      // relative times below are seconds from posInput.baseMs (clock time of the first movement; set by core)
      lineReturns: s.lineReturns || [],
      drifts,
      minutes: s.minutes || [],
      raw: s.raw || null,
      params: s.params || null,
      gyro: Boolean(s.gyro),
      suspect: s.suspect || null,
      storageLimited: Boolean(s.storageLimited),
      date: s.date ?? null,
      posInput,
      parts: parts.map((p) => ({ rawLogId: p.id, boot: p.pen_boot, sid: p.pen_sid, startMs: p.start_ms, endMs: p.end_ms })),
    });
    const metrics = clean(s.metrics || null);

    const stmts = [
      db
        .prepare(
          `INSERT INTO sessions (id, pen_sid, start_ms, end_ms, tefillah, tefillah_user, time_unknown, excluded, deleted, feeling,
             metrics_json, detect_json, created_ms, updated_ms, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pen')
           ON CONFLICT(id) DO UPDATE SET pen_sid = excluded.pen_sid, start_ms = excluded.start_ms, end_ms = excluded.end_ms,
             tefillah = excluded.tefillah, tefillah_user = excluded.tefillah_user, time_unknown = excluded.time_unknown,
             excluded = excluded.excluded, deleted = excluded.deleted, feeling = excluded.feeling,
             metrics_json = excluded.metrics_json, detect_json = excluded.detect_json, updated_ms = excluded.updated_ms`
        )
        .bind(
          id,
          `${first.pen_boot}:${first.pen_sid}`,
          startMs,
          endMs,
          tefillah,
          userTef ? 1 : 0,
          bool01(b.timeUnknown),
          excluded,
          deleted,
          feeling,
          JSON.stringify(metrics),
          JSON.stringify(detectStore),
          t,
          t
        ),
      ...stmtsIn(db, 'DELETE FROM marks WHERE session_id IN', allOld),
      ...markStmts,
      ...stmtsIn(db, 'UPDATE raw_logs SET error = NULL, session_id = ? WHERE id IN', b.rowIds, [id]),
    ];
    for (const r of absorbed) {
      // A session merged into this one: move its check-in if this one has none.
      stmts.push(
        db
          .prepare(
            `UPDATE checkins SET session_id = ?, updated_ms = ? WHERE session_id = ?
             AND NOT EXISTS (SELECT 1 FROM checkins WHERE session_id = ?)`
          )
          .bind(id, t, r.id, id),
        db.prepare('DELETE FROM checkins WHERE session_id = ?').bind(r.id),
        db.prepare('DELETE FROM sessions WHERE id = ?').bind(r.id),
        tombstone(db, r.id, t)
      );
    }
    await db.batch(stmts);
    written.push(id);
    touchedIds.delete(id);
    absorbed.forEach((r) => touchedIds.delete(r.id));
  }

  // 3. Recordings that are not part of any session (too short, all still, or broken):
  //    keep the raw data, unlink it, and note why if it failed.
  const orphans = logs.filter((l) => !inSession.has(l.id)).map((l) => l.id);
  const failedById = new Map(failures.map((f) => [f.rowId, f.error]));
  const ostmts = [];
  const prevErr = new Map(logs.map((l) => [l.id, l.error]));
  for (const oid of orphans) {
    const err = failedById.get(oid);
    // count attempts in the text ("[2] ...") so a recording that always fails stops being retried
    const n = err ? (Number((/^\[(\d+)\]/.exec(prevErr.get(oid) || '') || [])[1]) || 0) + 1 : 0;
    ostmts.push(db.prepare('UPDATE raw_logs SET session_id = NULL, error = ? WHERE id = ?').bind(err ? `[${n}] ${err}` : null, oid));
  }
  if (ostmts.length) await db.batch(ostmts);

  // 4. Sessions that lost all their recordings: hide them (deleted = 1) instead of erasing,
  //    so confirmed marks and check-ins are never lost. Only pen sessions.
  for (const sid of touchedIds) {
    const still = await db.prepare('SELECT 1 AS x FROM raw_logs WHERE session_id = ? LIMIT 1').bind(sid).first();
    if (!still) {
      await db.prepare("UPDATE sessions SET deleted = 1, updated_ms = ? WHERE id = ? AND source = 'pen'").bind(t, sid).run();
    }
  }
  return { written, dropped: orphans.length - failures.length, failed: failures.length, errors: failures.map((f) => f.error) };
}

// ---------------------------------------------------------------- rows -> API objects

function sessionOut(r) {
  const metrics = parseJson(r.metrics_json);
  return {
    id: r.id,
    penSid: r.pen_sid,
    startMs: r.start_ms,
    endMs: r.end_ms,
    tefillah: r.tefillah,
    tefillahByUser: Boolean(r.tefillah_user),
    timeUnknown: Boolean(r.time_unknown),
    // not scored: the user said so, or it looks wrong (carried?) and the user has not said "score it"
    excluded: r.excluded === 1 || (r.excluded !== -1 && Boolean((parseJson(r.detect_json) || {}).suspect)),
    excludedByUser: r.excluded === 1,
    deleted: Boolean(r.deleted),
    feeling: r.feeling,
    label: parseJson(r.label_json),
    minutes: metrics ? metrics.minutes ?? null : null,
    metrics,
    detect: parseJson(r.detect_json),
    suspect: (parseJson(r.detect_json) || {}).suspect || null,
    source: r.source,
    createdMs: r.created_ms,
    updatedMs: r.updated_ms,
  };
}

function markOut(r) {
  const pos = parseJson(r.guess_json) || {};
  return {
    id: r.id,
    sessionId: r.session_id,
    tMs: r.t_ms,
    t: r.t_ms,
    tSec: r.t_sec,
    sectionGuess: r.section_guess,
    confidence: r.confidence,
    level: pos.level ?? null,
    sectionName: pos.sectionName ?? null,
    paragraph: pos.paragraph ?? null,
    ref: pos.ref ?? null,
    candidates: pos.candidates ?? [],
    section: r.section,
    confirmed: Boolean(r.confirmed),
    updatedMs: r.updated_ms,
  };
}

function wordOut(r) {
  return {
    id: r.id,
    hebrew: r.hebrew,
    meaning: r.meaning,
    sourceRef: r.source_ref,
    createdMs: r.created_ms,
    quizRight: r.quiz_right,
    quizWrong: r.quiz_wrong,
    deleted: Boolean(r.deleted),
    updatedMs: r.updated_ms,
  };
}

function checkinOut(r) {
  const b = (v) => (v === null ? null : Boolean(v));
  return {
    sessionId: r.session_id,
    minyan: b(r.minyan),
    bedBefore11: b(r.bed_before_11),
    phoneBefore: b(r.phone_before),
    updatedMs: r.updated_ms,
  };
}

async function sessionsWithMarks(db, ids) {
  if (!ids.length) return { sessions: [], marks: [] };
  const s = await selectIn(db, 'SELECT * FROM sessions WHERE id IN', ids);
  const m = await selectIn(db, 'SELECT * FROM marks WHERE session_id IN', ids);
  s.sort((a, b) => (a.start_ms ?? 0) - (b.start_ms ?? 0));
  m.sort((a, b) => a.t_ms - b.t_ms);
  return { sessions: s.map(sessionOut), marks: m.map(markOut) };
}

// ---------------------------------------------------------------- endpoints

async function ingest(request, env, core) {
  const db = env.DB;
  const body = await readJson(request);
  const items = body.items;
  if (!Array.isArray(items)) throw new HttpError(400, 'Nothing to upload: "items" must be a list of pen recordings.');
  // Each item carries the pen's hello and phone time from the sync it came with
  // (an older shape had one shared {pen:{hello}, phoneNowMs}; both work).
  const pen = body.pen || {};
  const sharedHello = pen.hello || (pen.now !== undefined ? pen : null);
  const t = now();

  // Check everything first, so a bad item changes nothing.
  const prepared = items.map((it, i) => {
    const meta = it && it.meta;
    if (!meta || meta.sid === undefined || meta.sid === null) {
      throw new HttpError(400, `Recording number ${i + 1} has no "meta" with a session id (sid).`);
    }
    // No guessing: a recording without its own boot number can't be dated safely.
    if (num(meta.boot) === null) throw new HttpError(400, `Recording ${meta.sid} has no boot number, so its time can't be checked.`);
    if (num(meta.t0) === null) throw new HttpError(400, `Recording ${meta.sid} has no start (t0).`);
    const hello = it.hello || sharedHello;
    if (!hello || num(hello.now) === null || num(hello.boot) === null) {
      throw new HttpError(400, `Recording ${meta.sid} came without the pen's hello (its clock and boot number at sync), so its time can't be checked.`);
    }
    const phoneNowMs = num(it.phoneNowMs) ?? num(body.phoneNowMs) ?? t;
    // Prefer the separate chunks (exact chunk boundaries); bytesB64 is all of them joined.
    let chunksB64 = null;
    let b64 = typeof it.bytesB64 === 'string' ? it.bytesB64 : null;
    let chunks;
    try {
      if (Array.isArray(it.chunksB64) && it.chunksB64.length && it.chunksB64.every((c) => typeof c === 'string')) {
        chunksB64 = it.chunksB64;
        chunks = chunksB64.map(b64ToBytes);
        if (b64 === null) {
          const all = new Uint8Array(chunks.reduce((n, x) => n + x.length, 0));
          let o = 0;
          for (const x of chunks) {
            all.set(x, o);
            o += x.length;
          }
          b64 = bytesToB64(all);
        }
      } else if (b64 !== null) {
        chunks = splitChunks(b64ToBytes(b64), num(core.CHUNK_SIZE) ?? DEFAULT_CHUNK_SIZE);
      }
    } catch {
      throw new HttpError(400, `Recording ${meta.sid} data is not valid base64.`);
    }
    if (b64 === null) throw new HttpError(400, `Recording ${meta.sid} has no data (chunksB64 or bytesB64).`);

    // Clock: same rules as core (SPEC 5). Length: from the data itself, because a recording
    // cut by a battery bump has no end time (t1 and last are null).
    let clock;
    let durationSec = 0;
    try {
      clock = core.fixClock(meta, hello, phoneNowMs);
      durationSec = num(core.decodeChunks(chunks, { sum: meta.sum || 1 }).durationSec) ?? 0;
    } catch {
      clock = clock || { offsetMs: 0, timeUnknown: true };
    }
    const metaEnd = num(meta.t1) ?? num(meta.last);
    if (!durationSec && metaEnd !== null) durationSec = Math.max(0, metaEnd - meta.t0);
    const startMs = clock.timeUnknown ? null : Math.round(meta.t0 * 1000 + (clock.offsetMs || 0));
    return {
      meta,
      hello,
      phoneNowMs,
      b64,
      chunksB64,
      startMs,
      endMs: startMs === null ? null : startMs + durationSec * 1000,
      timeUnknown: Boolean(clock.timeUnknown),
    };
  });

  // Battery log: one row per sync (keyed by the phone time, so a re-upload adds nothing).
  const seenSync = new Set();
  const batStmts = [];
  for (const p of prepared) {
    if (seenSync.has(p.phoneNowMs)) continue;
    seenSync.add(p.phoneNowMs);
    batStmts.push(
      db
        .prepare('INSERT OR IGNORE INTO pen_battery (ms, bat, free, fw) VALUES (?, ?, ?, ?)')
        .bind(p.phoneNowMs, num(p.hello.bat), num(p.hello.free), p.hello.fw === undefined ? null : String(p.hello.fw))
    );
  }
  if (batStmts.length) await db.batch(batStmts);

  // Latest pen status (battery, free space, firmware) for the app.
  const latest = prepared.reduce((a, p) => (!a || p.phoneNowMs > a.phoneNowMs ? p : a), null);
  if (latest) {
    await db
      .prepare('INSERT INTO pen_status (k, v_json) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v_json = excluded.v_json')
      .bind('hello', JSON.stringify({ ...latest.hello, receivedMs: t, phoneNowMs: latest.phoneNowMs }))
      .run();
  }

  const newIds = [];
  const retryIds = [];
  let duplicates = 0;
  for (const p of prepared) {
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO raw_logs (pen_boot, pen_sid, pen_t0, meta_json, hello_json, phone_now_ms, start_ms, end_ms,
           time_unknown, bytes_b64, chunks_json, received_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        p.meta.boot,
        String(p.meta.sid),
        p.meta.t0,
        JSON.stringify(p.meta),
        JSON.stringify(p.hello),
        p.phoneNowMs,
        p.startMs,
        p.endMs,
        bool01(p.timeUnknown),
        p.b64,
        p.chunksB64 ? JSON.stringify(p.chunksB64) : null,
        t
      )
      .run();
    const row = await db
      .prepare('SELECT id, session_id, error FROM raw_logs WHERE pen_boot = ? AND pen_sid = ? AND pen_t0 = ?')
      .bind(p.meta.boot, String(p.meta.sid), p.meta.t0)
      .first();
    if (res.meta && res.meta.changes > 0) newIds.push(row.id);
    else {
      duplicates++;
      // Already stored but never made into a session (e.g. an earlier upload failed half
      // way): process it again rather than answering "ok" and leaving it stuck.
      // Retried on later uploads, but at most 3 tries in all (a recording that always fails
      // would otherwise be retried forever); /api/reprocess still retries it after a fix.
      if (!row.session_id && !/^\[[3-9]\]|^\[\d\d+\]/.test(row.error || '')) retryIds.push(row.id);
    }
  }

  const todo = [...newIds, ...retryIds];
  if (!todo.length) {
    return json(request, { ok: true, received: items.length, added: 0, duplicates, dropped: 0, failed: 0, sessions: [], marks: [] });
  }

  // Everything that could merge with these recordings: anything stored within 10 minutes
  // of them, repeated until the group stops growing.
  const rows = await selectIn(db, 'SELECT * FROM raw_logs WHERE id IN', todo);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const knownNew = rows.filter((r) => !r.time_unknown && r.start_ms !== null);
  if (knownNew.length) {
    const gap = MERGE_GAP_MIN * MINUTE;
    let lo = Math.min(...knownNew.map((r) => r.start_ms)) - gap;
    let hi = Math.max(...knownNew.map((r) => r.end_ms ?? r.start_ms)) + gap;
    for (let guard = 0; guard < 50; guard++) {
      const { results } = await db
        .prepare('SELECT * FROM raw_logs WHERE time_unknown = 0 AND start_ms IS NOT NULL AND start_ms <= ? AND end_ms >= ?')
        .bind(hi, lo)
        .all();
      results.forEach((r) => byId.set(r.id, r));
      const all = [...byId.values()].filter((r) => !r.time_unknown && r.start_ms !== null);
      const lo2 = Math.min(...all.map((r) => r.start_ms)) - gap;
      const hi2 = Math.max(...all.map((r) => r.end_ms ?? r.start_ms)) + gap;
      if (lo2 === lo && hi2 === hi) break;
      lo = lo2;
      hi = hi2;
    }
  }

  const ctx = await processingContext(env, core);
  const r = await rebuild(env, core, [...byId.values()], ctx);
  const out = await sessionsWithMarks(db, r.written);
  return json(request, {
    ok: true,
    received: items.length,
    added: newIds.length,
    duplicates,
    dropped: r.dropped,
    failed: r.failed,
    errors: r.errors,
    ...out,
  });
}

async function reprocess(request, env, core) {
  const db = env.DB;
  const body = await readJson(request);
  // small pages: the free Workers plan allows ~10 ms of CPU per request
  const limit = Math.max(1, Math.min(10, num(body.limit) ?? 3));
  const offset = Math.max(0, num(body.offset) ?? 0);
  // Pick the page from the small columns only; load the raw data just for that page.
  // Ordered so recordings that merge are next to each other; a page is only cut at a gap
  // of 10+ minutes, so a session is never split across two pages.
  const { results } = await db
    .prepare('SELECT id, start_ms, end_ms, time_unknown FROM raw_logs ORDER BY time_unknown, start_ms, id LIMIT -1 OFFSET ?')
    .bind(offset)
    .all();
  const pageIds = [];
  let maxEnd = -Infinity;
  for (const r of results) {
    if (pageIds.length >= limit) {
      const gapOk = r.time_unknown || r.start_ms === null || r.start_ms - maxEnd >= MERGE_GAP_MIN * MINUTE;
      if (gapOk) break;
    }
    pageIds.push(r.id);
    if (!r.time_unknown && r.start_ms !== null) maxEnd = Math.max(maxEnd, r.end_ms ?? r.start_ms);
  }
  const ctx = await processingContext(env, core);
  const page = pageIds.length ? await selectIn(db, 'SELECT * FROM raw_logs WHERE id IN', pageIds) : [];
  const r = page.length ? await rebuild(env, core, page, ctx) : { written: [], dropped: 0, failed: 0, errors: [] };
  const next = offset + pageIds.length;
  return json(request, {
    ok: true,
    processed: pageIds.length,
    sessions: r.written.length,
    dropped: r.dropped,
    failed: r.failed,
    errors: r.errors,
    nextOffset: next < offset + results.length ? next : null,
  });
}

async function getState(request, env, url) {
  const db = env.DB;
  const sinceRaw = url.searchParams.get('since');
  const since = sinceRaw === null || sinceRaw === '' ? -1 : Number(sinceRaw);
  if (!Number.isFinite(since)) throw new HttpError(400, '"since" must be a time in milliseconds, like 1734700000000.');
  const serverNowMs = now() - SINCE_MARGIN_MS;
  const [s, m, w, c, settings, pen, gone, battery] = await Promise.all([
    db.prepare('SELECT * FROM sessions WHERE updated_ms > ? ORDER BY start_ms').bind(since).all(),
    // Marks changed since, plus the full mark list of every session returned (a rebuild can
    // remove marks, so for those sessions the app should replace its marks with this list).
    db
      .prepare('SELECT * FROM marks WHERE updated_ms > ? OR session_id IN (SELECT id FROM sessions WHERE updated_ms > ?) ORDER BY t_ms')
      .bind(since, since)
      .all(),
    db.prepare('SELECT * FROM words WHERE updated_ms > ? ORDER BY created_ms').bind(since).all(),
    db.prepare('SELECT * FROM checkins WHERE updated_ms > ?').bind(since).all(),
    loadSettings(db),
    db.prepare('SELECT k, v_json FROM pen_status').all(),
    db
      .prepare(
        "SELECT id FROM tombstones WHERE kind = 'session' AND deleted_ms > ? AND id NOT IN (SELECT id FROM sessions)"
      )
      .bind(since)
      .all(),
    db.prepare('SELECT ms, bat, free, fw FROM pen_battery ORDER BY ms DESC LIMIT 90').all(),
  ]);
  const last = (pen.results.find((r) => r.k === 'hello') || {}).v_json;
  const hello = parseJson(last);
  const penStatus = {
    last: hello
      ? { ms: hello.phoneNowMs ?? null, bat: hello.bat ?? null, free: hello.free ?? null, fw: hello.fw ?? null, boot: hello.boot ?? null, cap: hello.cap ?? null }
      : null,
    hello,
    batteryLog: battery.results.reverse(),
  };
  return json(request, {
    ok: true,
    serverNowMs,
    sessions: s.results.map(sessionOut),
    marks: m.results.map(markOut),
    words: w.results.map(wordOut),
    checkins: c.results.map(checkinOut),
    settings,
    calibration: settings.calibration ?? null,
    pen: penStatus,
    removedSessionIds: gone.results.map((r) => r.id),
  });
}

async function patchSession(request, env, core, id) {
  const db = env.DB;
  const body = await readJson(request);
  const row = await db.prepare('SELECT * FROM sessions WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'That session was not found. It may have been merged into another one; refresh the app.');
  const sets = [];
  const vals = [];
  if (body.excluded !== undefined) {
    sets.push('excluded = ?');
    vals.push(body.excluded ? 1 : -1); // false = an explicit "score it"
  }
  if (body.deleted !== undefined) {
    sets.push('deleted = ?');
    vals.push(bool01(body.deleted));
  }
  if (body.feeling !== undefined) {
    const f = body.feeling;
    if (f !== null && !(Number.isInteger(f) && f >= 1 && f <= 5)) {
      throw new HttpError(400, '"feeling" must be a whole number from 1 to 5 (or null to clear it).');
    }
    sets.push('feeling = ?');
    vals.push(f);
  }
  let newTef;
  if (body.tefillah !== undefined) {
    newTef = canonTefillah(core, body.tefillah);
    if (newTef === undefined) {
      throw new HttpError(400, `"tefillah" must be one of: ${(core.TEFILLOS || []).join(', ')}.`);
    }
    sets.push('tefillah = ?', 'tefillah_user = 1');
    vals.push(newTef);
  }
  if (body.label !== undefined) {
    const l = body.label;
    if (l !== null && (typeof l !== 'object' || Array.isArray(l))) {
      throw new HttpError(400, '"label" must look like {minutes, marks, lines, where} (or null to clear it).');
    }
    let label = null;
    if (l) {
      label = {};
      for (const k of ['minutes', 'marks', 'lines']) {
        if (l[k] === undefined || l[k] === null || l[k] === '') continue;
        const n = Number(l[k]);
        if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `In the label, "${k}" must be a number.`);
        label[k] = n;
      }
      if (l.where !== undefined && l.where !== null) label.where = String(l.where);
    }
    sets.push('label_json = ?');
    vals.push(label ? JSON.stringify(label) : null);
  }
  if (!sets.length) throw new HttpError(400, 'Nothing to change. Send excluded, deleted, feeling, tefillah or label.');
  const t = now();
  sets.push('updated_ms = ?');
  vals.push(t);
  await db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();

  // A different tefillah means different sections: place the unconfirmed marks again.
  if (newTef !== undefined && newTef !== row.tefillah && row.source === 'pen') {
    const ctx = await processingContext(env, core);
    const det = parseJson(row.detect_json, {}) || {};
    const { results } = await db.prepare('SELECT * FROM marks WHERE session_id = ? AND confirmed = 0').bind(id).all();
    const stmts = results.map((m) => {
      const pos = placeMark(core, det.posInput, ctx.settings, ctx.timeline, newTef, m.t_sec);
      return db
        .prepare('UPDATE marks SET section_guess = ?, confidence = ?, guess_json = ?, updated_ms = ? WHERE id = ?')
        .bind(pos ? pos.section ?? null : null, pos ? num(pos.confidence) : null, JSON.stringify(pos), t, m.id);
    });
    if (stmts.length) await db.batch(stmts);
  }
  const out = await sessionsWithMarks(db, [id]);
  return json(request, { ok: true, session: out.sessions[0], marks: out.marks });
}

async function postCheckin(request, env) {
  const db = env.DB;
  const body = await readJson(request);
  if (!body.sessionId) throw new HttpError(400, 'Which session is this for? "sessionId" is missing.');
  const sid = String(body.sessionId);
  const exists = await db.prepare('SELECT 1 AS x FROM sessions WHERE id = ?').bind(sid).first();
  if (!exists) throw new HttpError(404, 'That session was not found.');
  await db
    .prepare(
      `INSERT INTO checkins (session_id, minyan, bed_before_11, phone_before, updated_ms) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET minyan = excluded.minyan, bed_before_11 = excluded.bed_before_11,
         phone_before = excluded.phone_before, updated_ms = excluded.updated_ms`
    )
    .bind(sid, triState(body.minyan), triState(body.bedBefore11), triState(body.phoneBefore), now())
    .run();
  const row = await db.prepare('SELECT * FROM checkins WHERE session_id = ?').bind(sid).first();
  return json(request, { ok: true, checkin: checkinOut(row) });
}

async function relearnTimeline(db, core) {
  if (typeof core.learnTimeline !== 'function') return null;
  const { results } = await db
    .prepare(
      `SELECT m.section, m.t_sec, m.duration_sec, s.tefillah FROM marks m
       JOIN sessions s ON s.id = m.session_id
       WHERE m.confirmed = 1 AND m.section IS NOT NULL AND m.t_sec IS NOT NULL AND m.duration_sec > 0
         AND s.tefillah IS NOT NULL AND s.deleted = 0`
    )
    .all();
  let timeline;
  try {
    timeline = core.learnTimeline(results.map((r) => ({ tefillah: r.tefillah, section: r.section, markSec: r.t_sec, duration: r.duration_sec })));
  } catch {
    return null;
  }
  if (!timeline) return null;
  await db
    .prepare('INSERT INTO settings (k, v_json) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v_json = excluded.v_json')
    .bind('timeline', JSON.stringify(timeline))
    .run();
  return timeline;
}

async function patchMark(request, env, core, id) {
  const db = env.DB;
  const body = await readJson(request);
  const row = await db.prepare('SELECT * FROM marks WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'That mark was not found. Refresh the app.');
  const section = body.section !== undefined ? body.section : row.section;
  if (section !== null && typeof section !== 'string') throw new HttpError(400, '"section" must be a section name.');
  const confirmed = body.confirmed !== undefined ? bool01(body.confirmed) : section ? 1 : row.confirmed;
  await db.prepare('UPDATE marks SET section = ?, confirmed = ?, updated_ms = ? WHERE id = ?').bind(section, confirmed, now(), id).run();
  // Re-learn the personal timeline from all confirmed marks and save it as settings.timeline.
  let timeline = null;
  if (confirmed) timeline = await relearnTimeline(db, core);
  const out = await db.prepare('SELECT * FROM marks WHERE id = ?').bind(id).first();
  return json(request, { ok: true, mark: markOut(out), timeline });
}

async function postWord(request, env) {
  const db = env.DB;
  const body = await readJson(request);
  if (typeof body.hebrew !== 'string' || !body.hebrew.trim()) throw new HttpError(400, 'The word ("hebrew") is missing.');
  const id = body.id ? String(body.id) : crypto.randomUUID();
  const t = now();
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  // Fields left out keep their saved value (so a quiz update can't wipe the meaning, and
  // re-saving a word can't reset its quiz counts).
  await db
    .prepare(
      `INSERT INTO words (id, hebrew, meaning, source_ref, created_ms, quiz_right, quiz_wrong, deleted, updated_ms)
       VALUES (?, ?, ?, ?, ?, COALESCE(?, 0), COALESCE(?, 0), 0, ?)
       ON CONFLICT(id) DO UPDATE SET hebrew = excluded.hebrew,
         meaning = COALESCE(?, words.meaning), source_ref = COALESCE(?, words.source_ref),
         quiz_right = COALESCE(?, words.quiz_right), quiz_wrong = COALESCE(?, words.quiz_wrong),
         deleted = 0, updated_ms = excluded.updated_ms`
    )
    .bind(
      id,
      body.hebrew.trim(),
      typeof body.meaning === 'string' ? body.meaning : null,
      typeof body.sourceRef === 'string' ? body.sourceRef : null,
      num(body.createdMs) ?? t,
      count(body.quizRight),
      count(body.quizWrong),
      t,
      typeof body.meaning === 'string' ? body.meaning : null,
      typeof body.sourceRef === 'string' ? body.sourceRef : null,
      count(body.quizRight),
      count(body.quizWrong)
    )
    .run();
  const row = await db.prepare('SELECT * FROM words WHERE id = ?').bind(id).first();
  return json(request, { ok: true, id, word: wordOut(row) });
}

async function deleteWord(request, env, id) {
  const db = env.DB;
  // Soft delete, so other devices syncing with ?since= also learn it's gone.
  const res = await db.prepare('UPDATE words SET deleted = 1, updated_ms = ? WHERE id = ?').bind(now(), id).run();
  if (!res.meta || !res.meta.changes) throw new HttpError(404, 'That word was not found.');
  return json(request, { ok: true, id });
}

async function putSettings(request, env, core) {
  const db = env.DB;
  const body = await readJson(request);
  const keys = Object.keys(body).filter((k) => SETTING_KEYS.includes(k));
  const unknown = Object.keys(body).filter((k) => !SETTING_KEYS.includes(k));
  if (unknown.length) throw new HttpError(400, `Unknown setting: ${unknown.join(', ')}. Allowed: ${SETTING_KEYS.join(', ')}.`);
  if (!keys.length) throw new HttpError(400, `Nothing to save. Send one of: ${SETTING_KEYS.join(', ')}.`);
  // the app may send lowercase tefillah names; store core's spelling ("Shacharis")
  if (body.startPoints && typeof body.startPoints === 'object') {
    const sp = {};
    for (const [k, v] of Object.entries(body.startPoints)) sp[canonTefillah(core, k) || k] = v;
    body.startPoints = sp;
  }
  const stmts = keys.map((k) =>
    body[k] === null
      ? db.prepare('DELETE FROM settings WHERE k = ?').bind(k)
      : db.prepare('INSERT INTO settings (k, v_json) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v_json = excluded.v_json').bind(k, JSON.stringify(body[k]))
  );
  await db.batch(stmts);
  return json(request, { ok: true, settings: await loadSettings(db) });
}

async function importCsv(request, env, core) {
  const db = env.DB;
  if (typeof core.parseOldCsv !== 'function') throw new HttpError(503, 'Importing the old app\'s CSV is not ready yet on the server.');
  const type = request.headers.get('Content-Type') || '';
  let text;
  if (type.includes('application/json')) {
    const body = await readJson(request);
    text = body.csv ?? body.text;
  } else {
    text = await request.text();
  }
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'The CSV file is empty.');
  let rows;
  try {
    const settings = await loadSettings(db);
    void settings;
    // the old app's columns are Eastern time (date_et), whatever tz is set now
    rows = core.parseOldCsv(text, { tz: 'America/New_York' }) || [];
  } catch (e) {
    throw new HttpError(400, `Could not read that CSV file: ${e.message}`);
  }
  const t = now();
  let imported = 0;
  let skipped = 0;
  const stmts = [];
  for (const r of rows) {
    let startMs = num(r.startMs);
    if (startMs === null && r.date) {
      const d = Date.parse(r.date);
      if (Number.isFinite(d)) startMs = d;
    }
    if (!r.date && startMs === null) {
      skipped++;
      continue;
    }
    const minutes = num(r.minutes);
    let endMs = num(r.endMs);
    if (endMs === null && startMs !== null && minutes !== null) endMs = startMs + minutes * MINUTE;
    const tef = canonTefillah(core, r.tefillah) ?? null;
    const id = `c-${r.date ?? ''}-${tef ?? r.tefillah ?? ''}-${startMs ?? ''}`;
    const { date, rating } = r;
    const legacy = r.legacy || {};
    // Only the length is trusted. The old app's other numbers came from guessed settings, so
    // they are kept aside under "legacy" and never shown or scored. Its 1-5 "concentration"
    // becomes the feeling (1-5), never a %.
    const metrics = { minutes: minutes ?? (startMs !== null && endMs !== null ? Math.round((endMs - startMs) / MINUTE) : null) };
    const feeling = Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null;
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO sessions (id, pen_sid, start_ms, end_ms, tefillah, tefillah_user, time_unknown, feeling,
             metrics_json, detect_json, created_ms, updated_ms, source)
           VALUES (?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'csv')`
        )
        .bind(id, startMs, endMs, tef, tef ? 1 : 0, feeling, JSON.stringify(clean(metrics)), JSON.stringify(clean({ legacy, date })), t, t)
    );
  }
  for (const part of chunkList(stmts, 50)) {
    const res = await db.batch(part);
    for (const x of res) {
      if (x.meta && x.meta.changes > 0) imported++;
      else skipped++;
    }
  }
  return json(request, { ok: true, rows: rows.length, imported, skipped });
}

// Labeled sessions with their raw pen data, for the tuning tools (tools/fetch-labeled.mjs).
async function getLabeled(request, env, core) {
  const db = env.DB;
  const { results: sessions } = await db
    .prepare("SELECT id, label_json FROM sessions WHERE deleted = 0 AND label_json IS NOT NULL AND source = 'pen' ORDER BY start_ms")
    .all();
  const out = [];
  for (const s of sessions) {
    const { results: logs } = await db
      .prepare('SELECT * FROM raw_logs WHERE session_id = ? ORDER BY start_ms, pen_t0, id')
      .bind(s.id)
      .all();
    if (!logs.length) continue;
    out.push({
      id: s.id,
      label: parseJson(s.label_json),
      items: logs.map((l) => ({
        meta: parseJson(l.meta_json),
        chunksB64: l.chunks_json ? parseJson(l.chunks_json) : rowChunks(core, l).map(bytesToB64),
        hello: parseJson(l.hello_json),
        phoneNowMs: l.phone_now_ms,
      })),
    });
  }
  return json(request, { ok: true, sessions: out });
}

async function getRaw(request, env, id) {
  const db = env.DB;
  const rows = /^\d+$/.test(id)
    ? (await db.prepare('SELECT * FROM raw_logs WHERE id = ?').bind(Number(id)).all()).results
    : (await db.prepare('SELECT * FROM raw_logs WHERE session_id = ? ORDER BY start_ms, id').bind(id).all()).results;
  if (!rows.length) throw new HttpError(404, 'No raw recording found for that id.');
  return json(request, {
    ok: true,
    logs: rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      boot: r.pen_boot,
      sid: r.pen_sid,
      meta: parseJson(r.meta_json),
      hello: parseJson(r.hello_json),
      phoneNowMs: r.phone_now_ms,
      startMs: r.start_ms,
      endMs: r.end_ms,
      timeUnknown: Boolean(r.time_unknown),
      error: r.error,
      bytesB64: r.bytes_b64,
      chunksB64: parseJson(r.chunks_json),
      receivedMs: r.received_ms,
    })),
  });
}

// ---------------------------------------------------------------- router

// ---------- optional server backup of the phone's database ----------
// PUT /api/backup  {ms, sha, bytes, counts, parts:[base64 gzip pieces]}  -> replaces the backup
// GET /api/backup  -> the same shape (or {ok:true, backup:null})
async function putBackup(request, env) {
  const db = env.DB;
  const b = await readJson(request);
  if (!Array.isArray(b.parts) || !b.parts.length || b.parts.some((p) => typeof p !== 'string')) throw new HttpError(400, 'A backup needs its parts.');
  if (b.parts.length > 400) throw new HttpError(400, 'That backup is too big for this server.');
  // Never let a phone with fewer davenings (e.g. a cleared phone) replace a bigger backup by accident.
  if (!b.force) {
    const info = await db.prepare('SELECT counts_json FROM backup_info WHERE k = 1').first();
    const had = parseJson(info?.counts_json)?.sessions ?? 0;
    const now = b.counts?.sessions ?? 0;
    if (now < had) throw new HttpError(409, `Your server's backup has ${had} davenings but this phone has ${now}. To keep them, restore from the server instead.`);
  }
  const stmts = [db.prepare('DELETE FROM backups')];
  b.parts.forEach((p, i) => stmts.push(db.prepare('INSERT INTO backups (part, data) VALUES (?, ?)').bind(i, p)));
  stmts.push(db.prepare('INSERT INTO backup_info (k, ms, parts, bytes, sha, counts_json) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET ms = excluded.ms, parts = excluded.parts, bytes = excluded.bytes, sha = excluded.sha, counts_json = excluded.counts_json')
    .bind(num(b.ms) ?? now(), b.parts.length, num(b.bytes) ?? 0, String(b.sha || ''), b.counts ? JSON.stringify(b.counts) : null));
  await db.batch(stmts);
  return json(request, { ok: true, ms: num(b.ms) ?? now(), parts: b.parts.length });
}
async function getBackup(request, env) {
  const db = env.DB;
  const info = await db.prepare('SELECT * FROM backup_info WHERE k = 1').first();
  if (!info) return json(request, { ok: true, backup: null });
  const rows = (await db.prepare('SELECT part, data FROM backups ORDER BY part').all()).results;
  return json(request, { ok: true, backup: { ms: info.ms, sha: info.sha, bytes: info.bytes, counts: parseJson(info.counts_json), parts: rows.map((r) => r.data) } });
}

// GET /api/inbox?since=<row id>: raw pen recordings the server received (e.g. from the Android
// background sync) after that row, as the same items the phone would upload, so the phone can add
// them to its own on-phone data. At most 50 per call; "next" says where to continue.
async function getInbox(request, env, url) {
  // paged by row id (ids only grow), so recordings uploaded together are never skipped
  const since = Number(url.searchParams.get('since')) || 0;
  const rows = (await env.DB.prepare('SELECT * FROM raw_logs WHERE id > ? ORDER BY id LIMIT 50').bind(since).all()).results;
  const items = rows.map((r) => ({
    meta: parseJson(r.meta_json),
    chunksB64: parseJson(r.chunks_json) || (r.bytes_b64 ? [r.bytes_b64] : []),
    hello: parseJson(r.hello_json),
    phoneNowMs: r.phone_now_ms,
  }));
  const last = rows.length ? rows[rows.length - 1].id : since;
  return json(request, { ok: true, items, next: rows.length === 50 ? last : null, last });
}

export async function handle(request, env, core) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });

  try {
    if (path === '/' || path === '/api' || path === '/api/health') {
      if (method !== 'GET') throw new HttpError(405, 'Only GET works here.');
      return json(request, { ok: true, name: 'kavana-server', keySet: Boolean(env.KAVANA_KEY), dbBound: Boolean(env.DB) });
    }
    if (!path.startsWith('/api/')) throw new HttpError(404, `There is nothing at ${path}.`);
    if (!env.DB) throw new HttpError(500, 'The server has no database connected. Check the [[d1_databases]] part of wrangler.toml.');
    // On the phone (web/local/backend.js) this same code runs with env.LOCAL and no key.
    if (!env.LOCAL) await checkAuth(request, env);

    let seg;
    try {
      seg = path.split('/').slice(2).map(decodeURIComponent); // after "/api"
    } catch {
      throw new HttpError(400, 'That address has a broken %-code in it.');
    }
    if (seg.length > 2) throw new HttpError(404, `There is nothing at ${path}.`);
    const [a, b] = seg;
    switch (`${method} ${a}${b !== undefined ? '/:id' : ''}`) {
      case 'GET state':
        return await getState(request, env, url);
      case 'POST ingest':
        return await ingest(request, env, core);
      case 'PATCH sessions/:id':
        return await patchSession(request, env, core, b);
      case 'POST checkins':
        return await postCheckin(request, env);
      case 'PATCH marks/:id':
        return await patchMark(request, env, core, b);
      case 'POST words':
        return await postWord(request, env);
      case 'DELETE words/:id':
        return await deleteWord(request, env, b);
      case 'PUT settings':
        return await putSettings(request, env, core);
      case 'POST import/:id':
        if (b === 'csv') return await importCsv(request, env, core);
        break;
      case 'POST reprocess':
        return await reprocess(request, env, core);
      case 'GET labeled':
        return await getLabeled(request, env, core);
      case 'GET raw/:id':
        return await getRaw(request, env, b);
      case 'PUT backup':
        return await putBackup(request, env);
      case 'GET backup':
        return await getBackup(request, env);
      case 'GET inbox':
        return await getInbox(request, env, url);
    }
    throw new HttpError(404, `The server doesn't know "${method} ${path}".`);
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(request, e.status, e.message);
    return errorResponse(request, 500, `Something went wrong on the server: ${e && e.message ? e.message : String(e)}`);
  }
}
