// Decode the pen's binary chunk files (see docs/SPEC.md section 3).
import { KVdec, KVenc } from './features.mjs';

export const TAG = { STILLRUN: 2, TIME: 4, NOTE: 5, EVENT_BASE: 0x10, SUMMARY_BASE: 0x80 };
export const KIND = { SPIKE: 1, SWEEP_POS: 2, BTN_LONG: 3, BTN_TAP: 4, SWEEP_NEG: 5, CAPPED: 6 };
// CAPPED: the pen hit its per-minute limit; a = how many more candidates it skipped that minute

/**
 * Pen records (docs/SPEC.md section 3):
 *   0x80|flags, E, P        summary covering `sum` seconds (flags: still, spike, btn, dir<<3, axis<<5)
 *   0x02, N lo, N hi        N still seconds in a row
 *   0x10|kind, cs lo, cs hi, A, B   candidate event, centiseconds since start mod 65536
 *   0x04, s0..s3            time marker: seconds since start when the chunk began
 *   0x05, len, json...      note
 *
 * chunks: array of Uint8Array in order. opts.sum: seconds per summary record (meta.sum).
 * returns { seconds:[{i,e,pk,still,spike,btn,dir,axis}], events:[{kind,t,a,b,mag,pre}],
 *           stillRuns:[{i0,i1}], durationSec, notes }
 */
export function decodeChunks(chunks, opts = {}) {
  const sum = opts.sum || 1;
  const seconds = [];
  const events = [];
  const notes = [];
  let sec = 0;
  const pushSec = (o) => { seconds.push({ i: sec, ...o }); sec++; };
  for (const raw of chunks) {
    const d = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    let i = 0;
    while (i < d.length) {
      const tag = d[i];
      if (tag >= 0x80 && tag < 0xff) {
        if (i + 3 > d.length) break;
        const f = tag & 0x7f;
        const rec = {
          e: d[i + 1], pk: d[i + 2], still: !!(f & 1), spike: !!(f & 2), btn: !!(f & 4),
          dir: (f >> 3) & 3, axis: (f >> 5) & 3,
        };
        for (let k = 0; k < sum; k++) pushSec(k === 0 ? rec : { ...rec, spike: false, btn: false });
        i += 3;
      } else if (tag === TAG.STILLRUN) {
        if (i + 3 > d.length) break;
        const n = d[i + 1] | (d[i + 2] << 8);
        for (let k = 0; k < n; k++) pushSec({ e: 0, pk: 0, still: true, spike: false, btn: false, dir: 0, axis: 0, rle: true });
        i += 3;
      } else if (tag > TAG.EVENT_BASE && tag < 0x20) {
        if (i + 5 > d.length) break;
        const kind = tag & 15;
        const cs16 = d[i + 1] | (d[i + 2] << 8);
        // unwrap: pick the time closest to "now" (the current second)
        const base = sec * 100;
        let cs = cs16 + Math.round((base - cs16) / 65536) * 65536;
        if (cs < 0) cs = cs16;
        const a = d[i + 3], b = d[i + 4];
        events.push({ kind, t: cs / 100, a, b, mag: KVdec(a), pre: KVdec(b) });
        i += 5;
      } else if (tag === TAG.TIME) {
        if (i + 5 > d.length) break;
        const s = (d[i + 1] | (d[i + 2] << 8) | (d[i + 3] << 16)) + d[i + 4] * 16777216;
        // seconds missing before this chunk (should not happen): fill as unknown/still
        while (sec < s) pushSec({ e: 0, pk: 0, still: true, spike: false, btn: false, dir: 0, axis: 0, gap: true });
        i += 5;
      } else if (tag === TAG.NOTE) {
        const len = d[i + 1];
        try { notes.push(JSON.parse(new TextDecoder().decode(d.slice(i + 2, i + 2 + len)))); } catch { /* ignore */ }
        i += 2 + len;
      } else {
        break; // 0xFF (empty flash) or unknown: end of chunk
      }
    }
  }
  events.sort((x, y) => x.t - y.t);
  const stillRuns = [];
  let runStart = null;
  for (const s of seconds) {
    if (s.still && runStart === null) runStart = s.i;
    if (!s.still && runStart !== null) { stillRuns.push({ i0: runStart, i1: s.i }); runStart = null; }
  }
  if (runStart !== null) stillRuns.push({ i0: runStart, i1: seconds.length });
  return { seconds, events, stillRuns, durationSec: seconds.length, notes, sum };
}

// ---- encoder: does exactly what the firmware does; used by tests and the simulator ----
export function summaryByte(f) {
  return 0x80 | (f & 1) | (f & 2) | (f & 4) | (((f >> 3) & 3) << 3) | (((f >> 6) & 3) << 5);
}
export function encodeSession(seconds, events, { sum = 1 } = {}) {
  // seconds: [{e, pk, f}] from KVFeatures.onSecond ; events: [{kind, t, a, b}]
  const out = [4, 0, 0, 0, 0];
  let still = 0;
  let ei = 0;
  const evs = [...events].sort((a, b) => a.t - b.t);
  const flushStill = () => {
    while (still > 0) { const m = Math.min(still, 65535); out.push(2, m & 255, m >> 8); still -= m; }
  };
  let G = { n: 0 };
  const close = () => {
    G.f = (G.f & ~1) | G.still;
    if (G.still && !(G.f & 6)) still += G.n;
    else { flushStill(); out.push(summaryByte(G.f), KVenc(G.e / G.n), G.pk); }
    G = { n: 0 };
  };
  seconds.forEach((s, idx) => {
    while (ei < evs.length && evs[ei].t < idx + 1) {
      flushStill();
      const e = evs[ei++]; const cs = Math.round(e.t * 100) & 0xffff;
      out.push(0x10 | e.kind, cs & 255, cs >> 8, e.a, e.b);
    }
    if (!G.n) { G.e = 0; G.pk = 0; G.f = s.f; G.still = 1; }
    G.n++; G.e += KVdec(s.e); if (s.pk > G.pk) G.pk = s.pk;
    G.f |= (s.f & 6);
    if ((s.f >> 3) & 3) G.f = (G.f & ~24) | (s.f & 24);
    G.f = (G.f & ~192) | (s.f & 192);
    if (!(s.f & 1)) G.still = 0;
    if (G.n >= sum) close();
  });
  if (G.n) close();
  flushStill();
  return new Uint8Array(out);
}

export function b64ToBytes(b64) {
  if (typeof atob === 'function') {
    const s = atob(b64); const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export function bytesToB64(u8) {
  if (typeof btoa === 'function') {
    let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  }
  return Buffer.from(u8).toString('base64');
}

// standard CRC-32 (same as Espruino E.CRC32)
let CRC_TABLE = null;
export function crc32(u8) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
