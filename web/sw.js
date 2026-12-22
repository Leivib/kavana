// Offline cache for the app shell. Same-origin GETs go to the network first and fall back
// to the cache only when offline, so an update (including new pen software in
// gen/firmware.js) is never hidden behind an old cached copy. Bump CACHE on each release. The Kavana server and Sefaria are never cached
// here: their answers must be live.
const CACHE = 'kavana-shell-v12';
const SHELL = [
  './', './index.html', './styles.css', './app.js', './ui.js', './store.js', './api.js', './db.js',
  './ble.js', './pen.js', './core.js', './fallback.js', './actions.js', './sefaria.js',
  './manifest.webmanifest', './icon.svg', './icon-maskable.svg', './icon-192.png', './icon-512.png', './icon-maskable-192.png', './icon-maskable-512.png',
  './screens/today.js', './screens/session.js', './screens/week.js', './screens/words.js',
  './screens/quiz.js', './screens/settings.js', './screens/calibrate.js', './screens/aftersync.js',
  './screens/marks.js', './screens/reader.js', './demo.js',
  './gen/firmware.js', './gen/features.mjs',
  './core/score.js', './core/siddur.js', './core/siddur-data.js', './core/format.js', './core/detect.js',
  './core/calibrate.js', './core/calibrate-runner.js', './core/features.mjs', './core/sessions.js',
  './core/position.js', './core/process.js',
  './backup.js', './local/backend.js', './server/app.js', './server/csv.js', './server/schema.sql',
  './vendor/sql-wasm.js', './vendor/sql-wasm.wasm',
  './screens/experiments.js', './exp/match.js', './exp/runs.js', './exp/text.js', './exp/listen.js', './exp/camera.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (!sameOrigin && !isFont) return;
  if (sameOrigin && url.pathname.includes('/api/')) return;
  e.respondWith(
    caches.open(CACHE).then(async (c) => {
      try {
        const res = await fetch(e.request, { cache: 'no-cache' });
        if (res.ok || res.type === 'opaque') c.put(e.request, res.clone());
        return res;
      } catch {
        const hit = await c.match(e.request, { ignoreSearch: sameOrigin });
        if (hit) return hit;
        if (e.request.mode === 'navigate') return (await c.match('./index.html')) || Response.error();
        return Response.error();
      }
    }),
  );
});
