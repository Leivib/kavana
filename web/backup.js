// Backups of everything Kavana keeps on this phone.
//  - Export: downloads one file (kavana-backup-YYYY-MM-DD.json) with the whole database.
//  - Import: replaces what is on this phone with such a file.
//  - Optional "Back up to my server": after changes, the same file is sent to the person's own
//    Kavana server (PUT /api/backup), and can be brought back from there.
import { exportBytes, importBytes, counts, onChanged, localRequest } from './local/backend.js';
import { serverReq, backupConfigured } from './api.js';

const FORMAT = 'kavana-backup';

async function gzip(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function gunzip(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
function toB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(b) { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
async function sha(u8) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', u8)); return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join(''); }

/** The backup as an object (also what the server stores, split into parts). */
export async function makeBackup() {
  const raw = await exportBytes();
  const gz = await gzip(raw);
  return { app: 'kavana', format: FORMAT, version: 1, exportedMs: Date.now(), counts: await counts(), sha: await sha(raw), bytes: raw.length, data: toB64(gz) };
}

async function restore(obj) {
  if (!obj || obj.format !== FORMAT || typeof obj.data !== 'string') throw new Error('That file is not a Kavana backup. Nothing was changed.');
  const raw = await gunzip(fromB64(obj.data));
  if (obj.sha && (await sha(raw)) !== obj.sha) throw new Error('That backup is damaged (its check does not match). Nothing was changed.');
  await importBytes(raw);
  // Recordings this phone still has (from its pen syncs) but the backup may not: add them back.
  // Adding the same recording twice is harmless (it is recognised and skipped).
  const re = await readdPhoneRecordings();
  const c = await counts();
  return { ...c, readded: re };
}

async function readdPhoneRecordings() {
  const { listRaw } = await import('./db.js');
  const all = (await listRaw()).filter((x) => x && x.meta && (x.chunksB64 || x.bytesB64));
  let added = 0;
  for (let i = 0; i < all.length; i += 5) {
    const items = all.slice(i, i + 5).map((x) => ({ meta: x.meta, chunksB64: x.chunksB64 || [x.bytesB64], hello: x.hello, phoneNowMs: x.phoneNowMs }));
    const r = await localRequest('POST', '/ingest', { items });
    added += r.added || 0;
  }
  return added;
}

// ---------- file export / import ----------
export async function exportToFile() {
  const b = await makeBackup();
  const name = `kavana-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  // On a phone, offer the share sheet (save to Drive, send to yourself); else download.
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Kavana backup' }); return { name, counts: b.counts, shared: true }; }
    catch (e) { if (e.name === 'AbortError') return null; /* fall back to a download */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  localStorage.setItem('kv_last_export', String(Date.now()));
  return { name, counts: b.counts };
}

export async function importFromFile(file) {
  let obj;
  try { obj = JSON.parse(await file.text()); } catch { throw new Error('That file is not a Kavana backup. Nothing was changed.'); }
  return restore(obj);
}

// ---------- optional server backup ----------
const PART = 400000; // characters per part (keeps each database row small)
let timer = null;
let running = false;

export function serverStatus() {
  return { last: Number(localStorage.getItem('kv_backup_last')) || null, error: localStorage.getItem('kv_backup_error') || '' };
}

export async function backupToServer({ force = false } = {}) {
  if (running) return null;
  running = true;
  try {
    const b = await makeBackup();
    const parts = [];
    for (let i = 0; i < b.data.length; i += PART) parts.push(b.data.slice(i, i + PART));
    await serverReq('PUT', '/backup', { ms: b.exportedMs, sha: b.sha, bytes: b.bytes, counts: b.counts, parts, force }, { timeout: 120000 });
    localStorage.setItem('kv_backup_last', String(b.exportedMs));
    localStorage.removeItem('kv_backup_error');
    localStorage.removeItem('kv_backup_dirty');
    return b.counts;
  } catch (e) {
    localStorage.setItem('kv_backup_error', e.message || String(e));
    throw e;
  } finally {
    running = false;
  }
}

export async function restoreFromServer() {
  const r = await serverReq('GET', '/backup', undefined, { timeout: 120000 });
  if (!r.backup) throw new Error('There is no backup on that server yet.');
  return restore({ format: FORMAT, data: r.backup.parts.join(''), sha: r.backup.sha, counts: r.backup.counts });
}

/** Recordings the server got from the Android background sync -> into this phone's data. */
export async function pullInbox(ingest) {
  if (!backupConfigured()) return 0;
  let since = Number(localStorage.getItem('kv_inbox_since')) || 0;
  let added = 0;
  for (let i = 0; i < 20; i++) {
    const r = await serverReq('GET', '/inbox?since=' + since);
    if (r.items?.length) { const res = await ingest({ items: r.items }); added += res?.added || 0; }
    since = r.last ?? since;
    localStorage.setItem('kv_inbox_since', String(since));
    if (!r.next) break;
  }
  return added;
}

/** After any change on the phone, back up to the server a little later (if turned on). */
export function startAutoBackup() {
  onChanged(() => {
    localStorage.setItem('kv_backup_dirty', '1');
    if (!backupConfigured()) return;
    clearTimeout(timer);
    timer = setTimeout(() => { backupToServer().catch((e) => console.warn('backup later', e)); }, 20000);
  });
  // something changed last time but was not sent yet
  if (backupConfigured() && localStorage.getItem('kv_backup_dirty') === '1') {
    setTimeout(() => { backupToServer().catch((e) => console.warn('backup later', e)); }, 5000);
  }
}
