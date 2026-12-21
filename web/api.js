// Talks to the Kavana server (Cloudflare Worker). The server address and the personal key
// are typed in Settings and kept in this phone's localStorage ('kv_api', 'kv_key').
// The live server's address is built in (DEFAULT_API); until the key is saved the app shows a
// setup card.
export const DEFAULT_API = 'https://kavana-server.leivib.workers.dev';

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
    this.offline = status === 0;
  }
}

export function getConfig() {
  return { base: (localStorage.getItem('kv_api') || DEFAULT_API).replace(/\/+$/, '').replace(/\/api$/, ''), key: localStorage.getItem('kv_key') || '' };
}

/** Accepts "https://x.workers.dev", "https://x.workers.dev/" or ".../api" and stores the origin+path without /api. */
export function setConfig(base, key) {
  let b = String(base || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
  if (b && !/^https?:\/\//i.test(b)) b = 'https://' + b;
  if (b) localStorage.setItem('kv_api', b); else localStorage.removeItem('kv_api');
  const k = String(key || '').trim();
  if (k) localStorage.setItem('kv_key', k); else localStorage.removeItem('kv_key');
}

export const configured = () => !!getConfig().base && !!getConfig().key;

export async function req(method, path, body, { timeout = 20000, raw = false } = {}) {
  const { base, key } = getConfig();
  if (!base) throw new ApiError('No server address yet. Add it in Settings.', -1);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const headers = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  let payload;
  if (body !== undefined) {
    if (typeof body === 'string') { headers['Content-Type'] = 'text/plain'; payload = body; }
    else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  let res;
  try {
    res = await fetch(base + '/api' + path, { method, headers, body: payload, signal: ctl.signal });
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'The server took too long to answer.' : "Can't reach the server. Are you online?", 0);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new ApiError('The server said the key is wrong. Check it in Settings.', res.status);
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).error || ''; } catch { /* not json */ }
    throw new ApiError(`The server had a problem (${res.status})${msg ? ': ' + msg : ''}.`, res.status);
  }
  if (raw) return res;
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

export const api = {
  state: (since) => req('GET', '/state' + (since ? `?since=${encodeURIComponent(since)}` : '')),
  ingest: (body) => req('POST', '/ingest', body, { timeout: 60000 }),
  patchSession: (id, patch) => req('PATCH', `/sessions/${encodeURIComponent(id)}`, patch),
  checkin: (c) => req('POST', '/checkins', c),
  patchMark: (id, patch) => req('PATCH', `/marks/${encodeURIComponent(id)}`, patch),
  addWord: (w) => req('POST', '/words', w),
  deleteWord: (id) => req('DELETE', `/words/${encodeURIComponent(id)}`),
  putSettings: (s) => req('PUT', '/settings', s),
  importCsv: (text) => req('POST', '/import/csv', text, { timeout: 60000 }),
};
