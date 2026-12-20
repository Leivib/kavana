# Kavana web app (`web/`)

A phone-first web app (PWA). Plain HTML, CSS and ES modules: no framework, no npm packages, no build step of its own.

## Deploy layout

`web/` is served as-is (for example on Cloudflare Pages). Before serving, run `node tools/build.mjs` at the repo root. It fills in:

- `web/core/`: a copy of `core/` (the app imports `./core/score.js`, `./core/siddur.js` and the rest from here)
- `web/gen/firmware.js`: the pen software for "Set up pen"
- `web/gen/features.mjs`: used to count line returns and taps live while calibrating
- `web/gen/ble-capacitor.js`: the native Bluetooth bridge, used only inside the Android app (copied by `android/scripts/copy-bridge.mjs`)

Do not edit `web/core/` or `web/gen/` by hand. If a core file is missing, the app still opens: `core.js` loads each module on its own, and `fallback.js` steps in. The fallbacks never make up a score; anything they can't work out is hidden.

## Try it without a pen or server

Serve `web/` (for example `npx --yes http-server web -p 8787`) and open `http://localhost:8787/?demo=1`. Demo mode loads sample data from `demo.js`. Nothing is sent to the server or saved on the phone. Without `?demo=1`, the demo file is never loaded.

## Files

| file | what it does |
|---|---|
| `index.html`, `styles.css` | page frame; colors come from `design/reference/*.dc.html`; dark or light follows the phone's setting |
| `app.js` | router (`#/today`, `#/session/<id>`, `#/week`, `#/words`, `#/quiz`, `#/settings`, `#/calibrate`, `#/sync`, `#/marks`, `#/read/<tefillah>/<section>`) and start-up |
| `store.js` | app data (the last `/api/state`, cached on the phone) and how server data is turned into what the screens use |
| `api.js` | talks to the server; the address and key are typed in Settings and kept in `localStorage` (`kv_api`, `kv_key`) |
| `db.js` | phone storage (IndexedDB): raw pen recordings waiting to upload, plus the cached state |
| `ble.js` | pen connection: Web Bluetooth (Nordic UART) in Chrome, the native bridge inside the Android app |
| `pen.js` | Set up pen, Sync (hello, get, CRC check, save on phone, ack, time), upload, pen settings, raw streaming |
| `actions.js` | the Sync button flow shared by Today and Settings |
| `sefaria.js` | siddur text and word meanings, fetched live from Sefaria |
| `screens/*.js` | one file per screen |
| `sw.js`, `manifest.webmanifest` | offline app shell, installable on the phone |
