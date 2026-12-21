// Kavana keeps everything ON THIS PHONE by default: every call below goes to the phone's own
// copy of the server code (web/local/backend.js), so no internet and no key are needed.
// A personal server is optional and only used for "Back up to my server" (web/backup.js);
// its address and key are kept in this phone's localStorage ('kv_api', 'kv_key').
import { localRequest } from './local/backend.js';

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
    this.offline = status === 0;
  }
}

/** The optional backup server (empty until the person turns backup on). */
export function getConfig() {
  return { base: (localStorage.getItem('kv_api') || '').replace(/\/+$/, '').replace(/\/api$/, ''), key: localStorage.getItem('kv_key') || '' };
}

/** Accepts "https://x.workers.dev", "https://x.workers.dev/" or ".../api". */
export function setConfig(base, key) {
  let b = String(base || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
  if (b && !/^https?:\/\//i.test(b)) b = 'https://' + b;
  if (b) localStorage.setItem('kv_api', b); else localStorage.removeItem('kv_api');
  const k = String(key || '').trim();
  if (k) localStorage.setItem('kv_key', k); else localStorage.removeItem('kv_key');
}

/** The app always works: data lives on the phone. */
export const configured = () => true;
export const backupConfigured = () => localStorage.getItem('kv_backup') === '1' && !!getConfig().base && !!getConfig().key;

export async function req(method, path, body) {
  try {
    return await localRequest(method, path, body);
  } catch (e) {
    throw new ApiError(e.message || String(e), e.status || 500);
  }
}

/** A call to the optional backup server. */
export async function serverReq(method, path, body, { timeout = 60000 } = {}) {
  const { base, key } = getConfig();
  if (!base) throw new ApiError('Add your server address first.', -1);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const headers = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  let payload;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(base + '/api' + path, { method, headers, body: payload, signal: ctl.signal });
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'The server took too long to answer.' : "Can't reach the server. Are you online?", 0);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new ApiError('The server said the key is wrong.', res.status);
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).error || ''; } catch { /* not json */ }
    throw new ApiError(`The server had a problem (${res.status})${msg ? ': ' + msg : ''}.`, res.status);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

export const api = {
  state: (since) => req('GET', '/state' + (since ? `?since=${encodeURIComponent(since)}` : '')),
  ingest: (body) => req('POST', '/ingest', body),
  patchSession: (id, patch) => req('PATCH', `/sessions/${encodeURIComponent(id)}`, patch),
  checkin: (c) => req('POST', '/checkins', c),
  patchMark: (id, patch) => req('PATCH', `/marks/${encodeURIComponent(id)}`, patch),
  addWord: (w) => req('POST', '/words', w),
  deleteWord: (id) => req('DELETE', `/words/${encodeURIComponent(id)}`),
  putSettings: (s) => req('PUT', '/settings', s),
  importCsv: (text) => req('POST', '/import/csv', text),
};
