// IndexedDB on the phone:
//  - "raw": every recording downloaded from the pen, saved BEFORE the pen is told to
//    delete it. Items stay queued (uploaded:false) until the server accepts them.
//  - "kv":  small key/value cache (last /api/state, pen info).
const DB = 'kavana';
const VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('raw')) db.createObjectStore('raw', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = mode === 'readwrite' && store === 'raw' ? db.transaction(store, mode, { durability: 'strict' }) : db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Phone storage write was cancelled'));
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** Asks the browser not to clear this app's storage when the phone runs low on space. */
export async function persist() {
  try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; }
}

/** Saves one downloaded recording. Resolves only after the write is committed (strict durability). */
export function putRaw(item) {
  return tx('raw', 'readwrite', (s) => { s.put({ uploaded: false, savedMs: Date.now(), ...item }); });
}
export async function listRaw({ pendingOnly = false } = {}) {
  const all = await tx('raw', 'readonly', (s) => reqP(s.getAll()));
  return pendingOnly ? all.filter((x) => !x.uploaded) : all;
}
export async function markUploaded(ids) {
  await tx('raw', 'readwrite', async (s) => {
    for (const id of ids) {
      const it = await reqP(s.get(id));
      if (it) s.put({ ...it, uploaded: true, uploadedMs: Date.now() });
    }
  });
}
/** Removes uploaded raw copies older than `days` (the server keeps its own copy). */
export async function pruneUploaded(days = 60) {
  const cutoff = Date.now() - days * 864e5;
  const all = await listRaw();
  await tx('raw', 'readwrite', (s) => {
    for (const it of all) if (it.uploaded && (it.uploadedMs || 0) < cutoff) s.delete(it.id);
  });
}

export async function getKV(k) {
  const r = await tx('kv', 'readonly', (s) => reqP(s.get(k)));
  return r ? r.v : undefined;
}
export function setKV(k, v) {
  return tx('kv', 'readwrite', (s) => { s.put({ k, v }); });
}
