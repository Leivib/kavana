# Kavana technical spec

This is the contract between the four parts: the pen firmware, the shared logic (`core/`),
the web/Android app (`web/`, `android/`) and the backend (`worker/`). Plain-English versions
live in `PLAN.md` and `TESTING.md`.

## 1. Big picture

```
Pen (Puck.js)                         Phone (web app or Android app)             Cloudflare
-------------                         ------------------------------             ----------
idle: 1.6 Hz motion check             "Set up pen": uploads firmware             Worker + D1
recording: 26 Hz accel+gyro           Sync: hello -> list -> get -> ack          /api/ingest runs core/
  core/features.js makes:             keeps raw copy (IndexedDB / files)         stores sessions,
  - one 3-byte summary per second     uploads raw to /api/ingest                 marks, words, checkins
  - "candidate" events (loose gates)  shows results
Storage: binary chunk files
```

Rule: **the pen only measures; it never decides.** It writes per-second summaries and
candidate events using loose gates. Strict rules (is this a mark? a real line return?)
live in `core/detect.js`, run on the phone and server, and can be re-run on old recordings
whenever the thresholds change. The only decisions the pen makes are auto start/stop.

## 2. Shared code (`core/`)

All `core/*.js` files are plain ES modules (`export function ...`) except
`core/features.js`, which must run on the Puck (Espruino, ES5 subset: `var`, `function`,
no classes, no arrow functions, no destructuring, no template strings). `tools/build.mjs`
generates `web/gen/features.mjs` (ESM wrapper) and `web/gen/firmware.js` (the minified
firmware as a JS string, `export const FIRMWARE = "..."; export const FIRMWARE_VERSION`).
The worker imports `core/*.js` directly (wrangler bundles them).

| module | main exports |
|---|---|
| `core/features.js` | `KVFeatures(params)` -> object with `push(t, ax,ay,az, gx,gy,gz)`, `flushSecond()`; callbacks `onSecond(rec)` `onEvent(ev)` (runs on pen and in calibration/replay) |
| `core/format.js` | `decodeChunks(bytesArray) -> {seconds:[], events:[], marks:[]}`, `encode*` (for tests), constants |
| `core/detect.js` | `DEFAULT_PARAMS`, `detect(decoded, params) -> {lineReturns:[t], marks:[t], drifts:[{t0,t1}], raw:{spikes, tapPairs, tapsAccepted, reversals, linesRejected}}` |
| `core/sessions.js` | `fixClock(metas, penHello, phoneNowMs)`, `mergeSessions(list, {gapMin:10, minMin:2})`, `guessTefillah(startMs, tz)` |
| `core/position.js` | `estimatePosition({tefillah, startPoint, sessionStartMs, markMs, lineReturns, stillRuns, timeline}) -> {section, paragraph, confidence, candidates:[{section,p}]}`; `learnTimeline(confirmedMarks)` |
| `core/siddur.js` | `SECTIONS[tefillah] = [{key, name, he, sefariaRef, lines, defaultStartSec, anchor?}]`, `START_POINTS` |
| `core/score.js` | `sessionMetrics(session, detected) -> {minutes, drifts, lpm, marks, focusPct|null}`, `compareToBaseline(metrics, history)`, `coach(...)`, `factors(checkins, sessions)` |
| `core/calibrate.js` | `calibrate(rawSamples, script) -> params` (from the "Calibrate pen" screen) |
| `core/csvimport.js` | `parseOldCsv(text) -> [{date, tefillah, startMs, endMs, minutes, rating, ...}]` |

`detect()` and `estimatePosition()` must never return `NaN`/`null` numbers to the UI as
numbers: missing values are `null` and the UI hides them.

## 3. Pen storage format

Files in Espruino `require("Storage")`:

* `.boot0` – the firmware (written by "Set up pen", runs on every boot).
* `kvcfg` – JSON settings (thresholds, mode). Written by `KV.cfg()`.
* `kvboot` – JSON `{n: bootCount}`; incremented at every boot.
* `kvm<sid>` – session meta JSON, `sid` = base36 counter, e.g. `kvm1a`.
  `{sid, boot, t0, t1|null, first, last, why:"auto"|"button"|"boot", fw, n:chunks}`
  times are pen seconds (`getTime()`). `t1` written at stop; `last` = last movement.
* `kvd<sid>_<n>` – binary data chunk, pre-allocated 2048 bytes, written in place.
  Bytes after the data are `0xFF`. Meta has `sum` (seconds per summary record) and `gyro`.
  Records:

| first byte | bytes | meaning |
|---|---|---|
| `0x80`–`0xF7` | `80|F E P` | summary of `sum` seconds (1 in data-logging mode, 5 normally). `F` bits: 0 still, 1 spike candidate, 2 button tap, 3-4 sweep direction (1 plus, 2 minus), 5-6 axis (0-2 automatic, 3 calibrated). `E` motion energy, `P` peak jolt, both log-scaled (`KVenc`) |
| `0x02` | `02 N N` | `N` (uint16 LE) still seconds in a row |
| `0x11`–`0x15` | `1K T T A B` | candidate event, kind `K` (1 spike, 2 sweep +, 3 button long, 4 button tap, 5 sweep -); `T` centiseconds since start, mod 65536 (unwrapped by the decoder using the running second count); `A`,`B` features (spike: size, stillness before; sweep: speed, movement along the line before) |
| `0x16` | `16 T T A 0` | the pen skipped `A` more candidate events that minute (per-minute caps: 20 spikes, 40 sweeps, 10 button taps; and none at all once free space is under 6 KB, when it keeps only the per-second essentials) |
| `0x04` | `04 S S S S` | at the start of every chunk: seconds of data before this chunk (uint32 LE) |
| `0x05` | `05 L ...` | JSON note of length `L` |

`0xFF` never starts a record, so the first `0xFF` marks the end of a chunk. Data is
written to flash when ~96 bytes are waiting and at least every 30 s while recording, so a
battery bump loses at most about 30 s. The firmware never compacts Storage while running;
`KV.tidy()` (sent by the phone after a sync) compacts and restarts the pen.

Measured with the simulator: normal mode 90-130 bytes a minute (4-5.5 hours in ~30 KB free),
data-logging mode 190-270 bytes a minute (about 2 hours). The pen reports the real free space
(`free`, `cap` minutes) at every sync; check it on the real Puck.

## 4. Bluetooth protocol (Nordic UART, Espruino REPL)

The phone sends JS commands prefixed with `\x10` (no echo) and ending in `\n`. The pen
answers with lines starting with `@`. Everything else on the line stream is ignored.

| phone sends | pen answers |
|---|---|
| `KV.hello(<phoneMs>)` | `@H{"fw":"1.0.0","now":<penSec>,"boot":n,"bat":<0-100>,"free":<bytes>,"rec":bool,"recSid":..,"stillFor":<sec>,"s":["1a","1b"],"cfg":{...},"cap":<minutes left>}` |
| `KV.get("<sid>")` | `@M{meta}`, then per chunk `n`: lines `@D<n>,<k>,<base64 piece>` (join pieces k=0,1..), then `@K<n>,<length>,<crc32>`; finally `@E<sid>,<chunks>`. `@X<sid>,recording` / `@X<sid>,missing` = skip |
| `KV.ack("<sid>")` | `@A<sid>` (files deleted) |
| `KV.time(<phoneMs>)` | `@T<penSec>` (sets clock) |
| `KV.cfg({...})` | `@C{full cfg}` (merged, saved) |
| `KV.raw(1)` / `KV.raw(0)` | stream `@R<base64>` every ~200 ms: int16 LE groups `[dtms, ax,ay,az, gx,gy,gz]` / stop |
| `KV.tidy()` | `@Y1` then the pen compacts its flash and restarts (only if not recording/streaming), else `@Y0` |
| `KV.stop()` | `@S` ends the current recording now (used before sync if the pen is still "recording" at home) |

Sync order: `hello` -> (if `rec` and `stillFor` >= 60: `stop`) -> for each sid: `get` -> verify
CRC per chunk -> save on phone -> `ack` -> `time` -> done. Upload item = `{meta, chunksB64:[...], hello, phoneNowMs}`. A session is acked **only after** the phone has saved it.

"Set up pen": `\x03` (stop), `reset(true)`, wait 1.5 s, check room, erase `.boot0` and
`kvfw`, write the firmware to `kvfw` in 192-byte pieces (each answered by `@W<offset>`), check
`E.CRC32` of `kvfw` (`@V<crc>`), then write `.boot0` = `eval(require("Storage").read("kvfw"));`
and `load()`. A copy that stops part way leaves no `.boot0`, so nothing half-written runs. Old-app files `kav`, `kavmeta` are erased.

## 5. Clock fixing

Each meta stores `boot`. At `hello` the pen reports `now` and `boot`.
* same boot and pen clock looks wrong (before 2024): shift by `phoneNow - penNow`.
* pen clock looked right when recorded (after 2024): keep.
* different boot and clock wrong: time unknown -> keep the session, flag `timeUnknown`, ask
  the user to pick the tefillah; never invent a time.

## 6. Backend (Cloudflare Worker + D1)

Auth: `Authorization: Bearer <KAVANA_KEY>` (one personal key, stored as a Worker secret).

| method | path | body / result |
|---|---|---|
| GET | `/api/state?since=` | `{sessions, marks, words, checkins, settings, calibration}` |
| POST | `/api/ingest` | `{pen:{hello}, items:[{meta, bytesB64}] , phoneNowMs}` -> processes with core, stores raw + results, returns new sessions |
| PATCH | `/api/sessions/:id` | `{excluded, tefillah, feeling, deleted}` |
| POST | `/api/checkins` | `{sessionId, minyan, bedBefore11, phoneBefore}` |
| PATCH | `/api/marks/:id` | `{section, confirmed:true}` |
| POST/DELETE | `/api/words` `/api/words/:id` | saved words |
| PUT | `/api/settings` | `{startPoints, params, timeline}` |
| POST | `/api/import/csv` | old app CSV text |
| POST | `/api/reprocess` | re-run detection on all stored raw data with current params |
| GET | `/api/raw/:id` | raw bytes (for tuning tools) |

## 7. Android background sync

Native Java plugin `KavanaBle` in the Capacitor app:
* `BluetoothLeScanner.startScan(filters=[device address], settings, PendingIntent)` – the
  OS wakes the app's `BroadcastReceiver` when the pen is seen, even if the app is closed.
* The receiver starts a short foreground service ("Syncing pen…") that runs the same
  protocol as section 4 (hello/get/ack/time), writes each session to app storage, uploads
  to `/api/ingest`, then stops. Rate limit: at most once every 20 minutes unless the pen
  advertises new data (manufacturer data byte = number of finished sessions waiting).
