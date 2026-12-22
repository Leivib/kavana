// Kavana web app: router + start-up. Screens live in ./screens/*.js and return
// {html, mount(root)}; the router swaps them into #app.
import { loadCore } from './core.js';
import { store, init, refresh, onChange } from './store.js';
import { flushQueue } from './actions.js';
import { startAutoBackup, pullInbox } from './backup.js';
import { api } from './api.js';
import { toast } from './ui.js';

// sample data: ?demo=1, or the "Show sample week" switch in Settings (real data is untouched)
const DEMO = new URLSearchParams(location.search).get('demo') === '1' || localStorage.getItem('kv_sample') === '1';

const ROUTES = {
  today: () => import('./screens/today.js'),
  session: () => import('./screens/session.js'),
  week: () => import('./screens/week.js'),
  words: () => import('./screens/words.js'),
  quiz: () => import('./screens/quiz.js'),
  settings: () => import('./screens/settings.js'),
  calibrate: () => import('./screens/calibrate.js'),
  sync: () => import('./screens/aftersync.js'),
  marks: () => import('./screens/marks.js'),
  read: () => import('./screens/reader.js'),
  // separate test page: loaded only when opened, shares nothing with the pen code
  experiments: () => import('./screens/experiments.js'),
};

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const name = ROUTES[parts[0]] ? parts[0] : 'today';
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  return { name, params: parts.slice(1), q, key: h };
}

const app = document.getElementById('app');
let current = null;
let currentMod = null;
let cleanup = null;
let renderSeq = 0;

async function show({ keepScroll = false } = {}) {
  const r = parseHash();
  const seq = ++renderSeq;
  const mod = await ROUTES[r.name]();
  if (seq !== renderSeq) return;
  const prevScroll = keepScroll ? app.querySelector('.scroll')?.scrollTop || 0 : 0;
  try { cleanup?.(); } catch { /* ignore */ }
  cleanup = null;
  let view;
  try {
    view = mod.render(r.params, r.q);
  } catch (e) {
    console.error(e);
    view = { html: `<div class="screen"><div class="scroll" style="padding:40px 20px"><h2>Something went wrong</h2><p class="hint">${String(e.message).replace(/</g, '&lt;')}</p><a class="btn" href="#/today">Back to Today</a></div></div>` };
  }
  // keep banners/toasts that live inside #app
  const banner = app.querySelector('.banner');
  const sheets = keepScroll ? [...app.querySelectorAll('.shade')] : [];
  if (!keepScroll) app.querySelectorAll('.shade').forEach((x) => x.remove());
  app.innerHTML = view.html;
  if (banner) app.appendChild(banner);
  for (const sh of sheets) app.appendChild(sh);
  current = r;
  currentMod = mod;
  const sc = app.querySelector('.scroll');
  if (sc && prevScroll) sc.scrollTop = prevScroll;
  if (localStorage.getItem('kv_sample') === '1' && r.name !== 'experiments') {
    const bar = document.createElement('button');
    bar.className = 'samplebar';
    bar.textContent = 'Sample week, not your davening. Tap to turn off.';
    bar.addEventListener('click', () => { localStorage.removeItem('kv_sample'); location.replace(location.pathname + '#/today'); location.reload(); });
    app.querySelector('.screen')?.prepend(bar);
  }
  try { cleanup = view.mount?.(app) || null; } catch (e) { console.error(e); }
  if (!keepScroll) app.querySelector('h1, h2, .cap')?.closest('.screen')?.focus?.();
}

// Back buttons: go back in history when we came from inside the app, else to a sensible page.
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act="back"]');
  if (!b) return;
  e.preventDefault();
  if (history.length > 1 && sessionStorage.getItem('kv_nav')) history.back();
  else location.hash = b.dataset.href || '#/today';
});

window.addEventListener('hashchange', () => { sessionStorage.setItem('kv_nav', '1'); show(); });
// Screens with their own step-by-step state set `export const keepOnChange = true`.
onChange(() => { if (current && !currentMod?.keepOnChange) show({ keepScroll: true }); });

async function start() {
  if (DEMO) document.title = 'Kavana (demo)';
  await loadCore();
  await init(DEMO);
  await show();
  if (!DEMO) {
    refresh();
    flushQueue();
    startAutoBackup();
    // ask Chrome not to clear Kavana's storage when the phone runs low on space
    navigator.storage?.persist?.().then((ok) => localStorage.setItem('kv_persist', ok ? '1' : '0')).catch(() => {});
    // recordings the Android app synced in the background to your server (only with server backup on)
    pullInbox(api.ingest).then((n) => { if (n) { refresh(); toast(`Added ${n} recording${n > 1 ? 's' : ''} synced in the background.`); } }).catch((e) => console.warn('inbox', e));
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('sw', e));
  } else {
    toast(localStorage.getItem('kv_sample') === '1' ? 'Showing a sample week. Turn it off in Settings to see yours.' : 'Demo mode: sample data, nothing is saved.');
  }
}
start();

export { store };
