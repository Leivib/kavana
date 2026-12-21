// Pen flows built on ble.js, following docs/SPEC.md §4:
//  setupPen()  – "Set up pen": put the firmware on the pen as .boot0 and start it.
//  syncPen()   – hello -> get each finished recording -> check CRC -> save on phone ->
//                ack (pen deletes it) -> set the pen clock.
//  uploadQueued() – send saved recordings to the server (POST /api/ingest); anything
//                that fails stays queued on the phone and is retried later.
import { pen, BleError } from './ble.js';
import * as db from './db.js';
import { api, configured } from './api.js';
import { loadFirmware } from './core.js';

const ok = (v) => typeof v === 'number' && Number.isFinite(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** How long setup waits for each piece's receipt (tests shorten it). */
export const SETUP_TIMING = { piece: 96, receiptMs: 20000, checkMs: 15000, retryPauseMs: 400, reconnects: 3, reconnectPauseMs: 2000 };

// ---------- CRC-32 (ISO-HDLC, same as Espruino E.CRC32) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- byte helpers ----------
export function b64ToBytes(b64) {
  const s = atob(b64.trim());
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Firmware text as a byte string (one char per byte). Non-Latin-1 text is stored as UTF-8. */
function toByteString(text) {
  // eslint-disable-next-line no-control-regex
  if (!/[^\x00-\xff]/.test(text)) return text;
  return Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join('');
}
const byteStringToBytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// ---------- pen info kept on the phone ----------
export function penInfo() {
  try { return JSON.parse(localStorage.getItem('kv_pen') || '{}'); } catch { return {}; }
}
function savePenInfo(patch) {
  localStorage.setItem('kv_pen', JSON.stringify({ ...penInfo(), ...patch }));
}

// ---------- hello ----------
export async function hello() {
  await pen.connect();
  const phoneMs = Date.now();
  const line = await pen.cmd(`KV.hello(${phoneMs})`, '@H', 8000, 'its hello (is the pen set up?)');
  let h;
  try { h = JSON.parse(line.slice(2)); } catch { throw new BleError('The pen sent a hello the app could not read.'); }
  h.phoneMs = phoneMs;
  savePenInfo({ fw: h.fw, bat: h.bat, free: h.free, cap: h.cap, rec: h.rec, cfg: h.cfg, seenMs: phoneMs, waiting: (h.s || []).length });
  return h;
}

// ---------- Set up pen ----------
export async function setupPen(onProgress = () => {}) {
  onProgress('Loading the pen software…', 0);
  const { code, version } = await loadFirmware();
  const body = toByteString(code);
  const total = body.length;

  onProgress('Connecting to the pen…', 0.02);
  await pen.connect();
  await pen.write('\x03');
  await sleep(300);
  onProgress('Clearing the pen…', 0.04);
  await pen.write('\x10reset(true);\n');
  await sleep(1500);
  // The old app saved its recordings with S.open("kav","a"), which Storage keeps as several
  // pieces; only StorageFile.erase() removes them all. Its data is not used (old history comes
  // from the CSV export), so it is cleared first, before measuring how much room there is.
  await pen.cmd('var S=require("Storage");try{S.open("kav","r").erase()}catch(e){};S.erase("kav");S.erase("kavmeta");print("@X")', '@X', 10000, 'a reply after clearing the old app\'s data');
  // Room check BEFORE erasing our own software, so a full pen never ends up with no software.
  const roomJs = `var S=require("Storage");var b=S.read(".boot0"),f=S.read("kvfw");var r=S.getFree()+(b?b.length:0)+(f?f.length:0);if(r<${total + 256}){S.compact();r=S.getFree()+(b?b.length:0)+(f?f.length:0);}print("@F"+r+","+E.getBattery())`;
  const [room, bat] = (await pen.cmd(roomJs, '@F', 20000, 'how much room it has')).slice(2).split(',').map(Number);
  if (ok(bat) && bat < 25) onProgress(`The pen's battery is low (${bat}%). If setup stops, put in a fresh CR2032.`, 0.05);
  if (!(room >= total + 256)) throw new BleError('The pen is too full to take the software. Sync it first, then try again. Nothing was changed.');
  // Safe order: first remove the start-up file, so a half-finished copy can never run.
  // The software goes into "kvfw"; only after its check number matches does ".boot0"
  // get one line that starts it. Kavana recordings (kvm*, kvd*) and settings (kvcfg) stay.
  // If a copy of THIS software stopped part way, we carry on where it stopped: both after
  // a Bluetooth drop during this run (it reconnects by itself) and on the next tap.
  const NO_SOFTWARE = 'The pen has no Kavana software right now (your recordings on it are safe). Keep the phone close and tap Set up pen again; it carries on where it stopped.';
  const P = SETUP_TIMING.piece;
  const RETRIES = 3;
  const crcOf = (s) => crc32(byteStringToBytes(s));
  let start = 0, exists = false;

  /** Asks the pen how much of this software it already has, and where to carry on from. */
  const probe = async () => {
    const st = await pen.cmd(`var S=require("Storage");S.erase(".boot0");var f=S.read("kvfw"),n=-1,c=0;if(f&&f.length==${total}){n=f.indexOf(String.fromCharCode(255));if(n<0)n=${total};c=n>0?E.CRC32(S.read("kvfw",0,n)):0;}else if(f){S.erase("kvfw");}f=undefined;print("@P"+n+","+c)`, '@P', 20000, 'a reply after clearing');
    const [had, hadCrc] = st.slice(2).split(',').map(Number);
    start = 0; exists = false;
    if (had >= 0) {
      const same = (hadCrc >>> 0) === crcOf(body.slice(0, had));
      // carry on only from a clean break between pieces (a piece cut off half way can't be
      // written over), or skip straight to the final check if it is all there already
      if (same && had === total) { start = total; exists = true; }
      else if (same && had >= P && had % P === 0) { start = had; exists = true; }
      else await pen.cmd('require("Storage").erase("kvfw");print("@X")', '@X', 8000, 'a reply after clearing');
    }
  };

  /** Writes one piece; a missing receipt is checked, and the piece resent up to RETRIES times. */
  const writePiece = async (off) => {
    const piece = body.slice(off, off + P);
    const want = crcOf(piece);
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt > 0) onProgress(`A piece did not arrive; trying again (${attempt} of ${RETRIES})…`, 0.05 + 0.85 * (off / total));
      // piece 0 always (re)creates the file at its full size
      const js = off === 0
        ? `require("Storage").write("kvfw",atob("${btoa(piece)}"),0,${total});print("@W0")`
        : `require("Storage").write("kvfw",atob("${btoa(piece)}"),${off});print("@W${off}")`;
      try {
        await pen.cmd(js, (l) => l === `@W${off}`, SETUP_TIMING.receiptMs, 'a write receipt');
        exists = true;
        return;
      } catch (e) {
        if (!pen.connected) throw e; // Bluetooth dropped: the caller reconnects
        // a command that arrived with a byte missing leaves the pen waiting for "the rest";
        // Ctrl-C clears that half line so the check below (and any resend) really runs
        try { await pen.write('\x03'); } catch (e3) { if (!pen.connected) throw e3; }
        await sleep(300);
        try {
          const q = await pen.cmd(`var f=require("Storage").read("kvfw",${off},${piece.length});print("@Q${off},"+(f===undefined?-1:E.CRC32(f)))`, (l) => l.startsWith(`@Q${off},`), SETUP_TIMING.checkMs, 'a check');
          const got = Number(q.split(',')[1]);
          if (got !== -1) exists = true;
          if ((got >>> 0) === want) return; // it arrived; only the receipt was lost
        } catch (e2) { if (!pen.connected) throw e2; }
        await sleep(SETUP_TIMING.retryPauseMs);
      }
    }
    throw new BleError(`The pen stopped answering.${pen.lastPenError() ? ` It said: "${pen.lastPenError()}".` : ''}`);
  };

  const batteryNote = () => (ok(bat) && bat < 40 ? ` The pen's battery reads ${bat}%. A weak coin battery can make the pen restart while it saves; a fresh CR2032 usually fixes this.` : '');
  await probe();
  let drops = 0;
  for (;;) {
    try {
      for (let off = start; off < total; off += P) {
        await writePiece(off);
        start = off + P;
        const done = Math.min(total, off + P);
        onProgress(`Copying to the pen… ${Math.round((done / total) * 100)}%${ok(bat) && bat < 25 ? ` (battery low: ${bat}%)` : ''}`, 0.05 + 0.85 * (done / total));
      }
      break;
    } catch (e) {
      if (pen.connected || drops >= SETUP_TIMING.reconnects) {
        const where = `at ${Math.round((Math.min(start, total) / total) * 100)}% (piece ${Math.floor(start / P) + 1} of ${Math.ceil(total / P)})`;
        throw new BleError(`The copy stopped ${where} (${e.message})${drops ? ` after the Bluetooth link dropped ${drops} time${drops > 1 ? 's' : ''}` : ''}.${batteryNote()} ${NO_SOFTWARE}`);
      }
      drops++;
      const pct = Math.round((Math.min(start, total) / total) * 100);
      onProgress(`Bluetooth dropped at ${pct}%. Reconnecting (${drops} of ${SETUP_TIMING.reconnects})…`, 0.05 + 0.85 * (start / total));
      await sleep(SETUP_TIMING.reconnectPauseMs);
      try {
        await pen.connect();
        await pen.write('\x03');
        await sleep(500);
        await probe(); // the pen may have restarted: ask again where to carry on
      } catch { /* counted as a drop; the loop tries again or gives up */ }
    }
  }

  onProgress('Checking the copy…', 0.92);
  const want = crc32(byteStringToBytes(body));
  const v = await pen.cmd('print("@V"+E.CRC32(require("Storage").read("kvfw")))', '@V', 10000, 'its check number');
  const got = Number(v.slice(2)) >>> 0;
  if (got !== want) {
    try { await pen.cmd('require("Storage").erase("kvfw");print("@X")', '@X', 5000, 'a reply'); } catch { /* ignore */ }
    throw new BleError(`The copy on the pen did not match. ${NO_SOFTWARE}`);
  }
  await pen.cmd('require("Storage").write(".boot0","eval(require(\\"Storage\\").read(\\"kvfw\\"));");print("@X")', '@X', 8000, 'a reply after the start-up file');

  onProgress('Starting the pen software…', 0.96);
  await pen.write('\x10load();\n');
  await sleep(2500);
  let h = null;
  for (let i = 0; i < 3 && !h; i++) {
    try { h = await hello(); } catch (e) {
      if (!pen.connected) { try { await pen.connect(); } catch { /* retry */ } }
      await sleep(1000);
    }
  }
  savePenInfo({ setupMs: Date.now(), fw: h?.fw || version });
  onProgress(h ? 'Pen is set up.' : 'Copied. The pen did not answer yet; press its button and try Sync.', 1);
  return { ok: true, version: h?.fw || version, answered: !!h };
}

// ---------- Sync ----------
// Accepts both download formats:
//   SPEC §4:   @M{meta}  @D<n>,<b64>               ...  @E<sid>,<chunks>,<crc32 of all bytes>
//   firmware:  @M{meta}  @D<n>,<k>,<b64 piece> ...  @K<n>,<len>,<crc32 of chunk n>  @E<sid>,<chunks>
//   errors:    @X<sid>,recording | @X<sid>,missing
function getOne(sid) {
  return new Promise((resolve, reject) => {
    let meta = null;
    const pieces = []; // pieces[n][k] = bytes
    const chunkCrc = []; // chunkCrc[n] = {len, crc}
    let fwFormat = false; // firmware format: every chunk must have its own @K check
    let timer = 0;
    let finished = false;
    const done = (err, val) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      off();
      err ? reject(err) : resolve(val);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => done(new BleError('The pen stopped sending in the middle of a recording.')), 12000);
    };
    const joinBytes = (parts) => {
      const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    };
    const off = pen.onLine((line) => {
      try {
        if (line.startsWith('@M')) {
          const m = JSON.parse(line.slice(2));
          if (m && m.sid != null && String(m.sid) !== sid) return; // another recording's stream
          meta = m;
          pieces.length = 0;
          chunkCrc.length = 0;
          arm();
        } else if (!meta) {
          return; // ignore data until this recording's @M has arrived
        } else if (line.startsWith('@D')) {
          const f = line.slice(2).split(',');
          const n = Number(f[0]);
          const k = f.length >= 3 ? Number(f[1]) : 0;
          if (f.length >= 3) fwFormat = true;
          (pieces[n] ||= [])[k] = b64ToBytes(f[f.length - 1]);
          arm();
        } else if (line.startsWith('@K')) {
          const [n, len, crc] = line.slice(2).split(',').map(Number);
          chunkCrc[n] = { len, crc: crc >>> 0 };
          arm();
        } else if (line.startsWith('@X')) {
          const [s, why] = line.slice(2).split(',');
          if (s !== sid) return;
          const e = new BleError(why === 'recording' ? 'That recording is still going.' : 'That recording is no longer on the pen.');
          e.skip = true;
          done(e);
        } else if (line.startsWith('@E')) {
          const [s, cnt, crc] = line.slice(2).split(',');
          if (s !== sid) return;
          const n = Number(cnt);
          const chunks = [];
          for (let i = 0; i < n; i++) {
            const p = pieces[i];
            if (!p || p.length === 0) return done(new BleError(`Piece ${i + 1} of ${n} went missing.`));
            for (let k = 0; k < p.length; k++) if (!p[k]) return done(new BleError(`Part of piece ${i + 1} went missing.`));
            const c = joinBytes(p);
            const want = chunkCrc[i];
            const needOwnCheck = fwFormat || crc === undefined || crc === '';
            if (needOwnCheck && !want) return done(new BleError(`Piece ${i + 1} of ${n} arrived without its check number.`));
            if (want && (c.length !== want.len || crc32(c) !== want.crc)) return done(new BleError('A recording arrived damaged (check number did not match).'));
            chunks.push(c);
          }
          const all = joinBytes(chunks);
          if (crc !== undefined && crc !== '' && crc32(all) !== Number(crc) >>> 0) return done(new BleError('A recording arrived damaged (check number did not match).'));
          if (!meta) return done(new BleError('The pen sent data without its details.'));
          done(null, { meta, chunks, all });
        }
      } catch (e) {
        done(new BleError('Could not read what the pen sent: ' + e.message));
      }
    });
    arm();
    pen.write(`\x10KV.get("${sid}")\n`).catch((e) => done(e));
  });
}

/**
 * Downloads every finished recording. Each one is saved on the phone first and only then
 * acked (so the pen deletes it). Returns {hello, saved:[raw items]}.
 */
export async function syncPen(onProgress = () => {}) {
  onProgress('Connecting to the pen…', 0);
  db.persist();
  let h = await hello();
  // 300 s = the pen's own auto-stop: never cut a davening at Shemoneh Esrei (3+ min still)
  if (h.rec && (h.stillFor ?? 0) >= 300) {
    // The pen is "recording" but has been still for 5 minutes: it is about to stop by itself. End it now.
    onProgress('Ending the recording on the pen…', 0.05);
    try { await pen.cmd('KV.stop()', '@S', 5000, 'a stop receipt'); h = await hello(); } catch (e) { console.warn(e); }
  }
  let sids = (h.s || []).slice();
  if (h.rec) sids = h.recSid != null ? sids.filter((x) => x !== String(h.recSid)) : sids.slice(0, -1); // skip the one still recording
  const saved = [];
  const penHello = { ...h };
  for (let i = 0; i < sids.length; i++) {
    const sid = sids[i];
    onProgress(`Getting recording ${i + 1} of ${sids.length}…`, (i + 0.2) / (sids.length + 1));
    let got;
    try { got = await getOne(sid); } catch (e) {
      if (e.skip) continue;
      onProgress('Trying that one again…', (i + 0.4) / (sids.length + 1));
      got = await getOne(sid);
    }
    const item = {
      id: `${h.boot}:${sid}:${got.meta.t0 ?? ''}:${h.phoneMs}`,
      sid, meta: got.meta, hello: penHello, phoneNowMs: h.phoneMs,
      bytesB64: bytesToB64(got.all),
      chunksB64: got.chunks.map(bytesToB64),
    };
    await db.putRaw(item); // committed to phone storage before the pen may delete it
    await pen.cmd(`KV.ack("${sid}")`, (l) => l === `@A${sid}`, 8000, 'a delete receipt');
    saved.push(item);
  }
  try { await applyPendingCfg(); } catch (e) { console.warn('pending settings not sent', e); }
  onProgress('Setting the pen clock…', 0.95);
  // the pen ignores a clock change while recording; only send it when it isn't
  if (!h.rec) { try { await pen.cmd(`KV.time(${Date.now()})`, '@T', 5000, 'a clock receipt'); } catch (e) { console.warn(e); } }
  // Deleted recordings still take room until the pen tidies its flash. It must not do that
  // while running (its own code lives there), so it tidies and restarts itself now.
  if (!h.rec && saved.length && (h.free ?? Infinity) < 15000) {
    try { await pen.cmd('KV.tidy()', (l) => l === '@Y1' || l === '@Y0', 5000, 'a tidy receipt'); } catch (e) { console.warn(e); }
  }
  savePenInfo({ lastSync: Date.now(), waiting: 0 });
  return { hello: h, saved, stillRecording: !!h.rec };
}

/** Uploads everything still queued on the phone. Returns {sessions, marks, uploaded} or null when nothing was sent. */
export async function uploadQueued() {
  if (!configured()) return null;
  const pending = await db.listRaw({ pendingOnly: true });
  if (!pending.length) return null;
  const groups = new Map();
  for (const it of pending) {
    const k = String(it.phoneNowMs);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const out = { sessions: [], marks: [], uploaded: 0 };
  for (const items of groups.values()) {
    const res = await api.ingest({
      pen: { hello: items[0].hello },
      items: items.map((x) => ({ meta: x.meta, bytesB64: x.bytesB64, chunksB64: x.chunksB64 })),
      phoneNowMs: items[0].phoneNowMs,
    });
    await db.markUploaded(items.map((x) => x.id));
    out.uploaded += items.length;
    out.sessions.push(...(res.sessions || []));
    out.marks.push(...(res.marks || []));
    if (res.summaries) (out.summaries ||= []).push(...res.summaries);
  }
  return out;
}

// ---------- settings + raw streaming ----------
/** Settings waiting to be sent to the pen the next time it connects (e.g. the gyro switch). */
export function pendingCfg() {
  try { return JSON.parse(localStorage.getItem('kv_pending_cfg') || 'null'); } catch { return null; }
}
export function queueCfg(obj) {
  localStorage.setItem('kv_pending_cfg', JSON.stringify({ ...(pendingCfg() || {}), ...obj }));
}
/** Sends queued settings if the pen is connected. Returns true when sent. */
export async function applyPendingCfg() {
  const p = pendingCfg();
  if (!p || !pen.connected) return false;
  await penCfg(p);
  localStorage.removeItem('kv_pending_cfg');
  return true;
}

export async function penCfg(obj) {
  await pen.connect();
  const line = await pen.cmd(`KV.cfg(${JSON.stringify(obj)})`, '@C', 8000, 'its settings');
  const cfg = JSON.parse(line.slice(2));
  savePenInfo({ cfg });
  return cfg;
}

/**
 * Decodes one @R payload: int16 LE groups [time, ax, ay, az, gx, gy, gz].
 * The firmware sends time as (ms & 0x7fff), a clock that wraps every 32.768 s; the caller
 * unwraps it with RawClock below.
 */
export function decodeRaw(b64) {
  const b = b64ToBytes(b64);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = [];
  for (let o = 0; o + 14 <= b.length; o += 14) {
    const g = [];
    for (let i = 0; i < 7; i++) g.push(dv.getInt16(o + i * 2, true));
    out.push(g);
  }
  return out;
}
/** Turns the wrapping 15-bit ms stamps into seconds since streaming began. */
export class RawClock {
  constructor() { this.prev = null; this.t = 0; }
  sec(stamp) {
    const v = stamp & 0x7fff;
    if (this.prev !== null) this.t += ((v - this.prev) & 0x7fff) / 1000;
    this.prev = v;
    return this.t;
  }
}

let rawOff = null;
export async function startRaw(onGroups) {
  await pen.connect();
  rawOff?.();
  rawOff = pen.onLine((l) => { if (l.startsWith('@R')) onGroups(decodeRaw(l.slice(2))); });
  await pen.cmd('KV.raw(1)', '@r', 5000, 'a reply to start streaming').catch(() => {});
}
export async function stopRaw() {
  try { if (pen.connected) await pen.write('\x10KV.raw(0)\n'); } finally { rawOff?.(); rawOff = null; }
}
