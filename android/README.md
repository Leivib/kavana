# Kavana Android app

This folder turns the Kavana web app into a real Android app, and adds the one thing a
website can't do: **sync the pen by itself when you walk in the door.**

---

## Part 1: For you (the person with the phone)

### Install the app (one time, then again for each update)

1. On your phone, open **github.com** in Chrome and sign in. Go to the **kavana** project.
2. Make a fresh app: tap **Actions** → **Android APK** → **Run workflow** → **Run workflow**.
   Wait about 10 minutes until it shows a green tick. (Only needed when there's a new version.)
3. Back on the project's main page, tap **Releases** (on the main page, scroll down to find it on the right side or under "About").
4. Tap **Kavana app (latest)**.
5. Under **Assets**, tap **kavana.apk**. It downloads (about 5 to 10 MB).
6. When it finishes, tap **Open** on the download message (or open your **Downloads** and tap
   `kavana.apk`).
7. The first time, Android says something like *"For your security, your phone is not allowed
   to install unknown apps from this source."* Tap **Settings**, turn on **Allow from this
   source**, then tap the back arrow.
8. Tap **Install**. If Google Play Protect warns you, tap **More details** then
   **Install anyway**. (It warns because the app isn't from the Play Store, not because
   anything is wrong.)
9. Tap **Open**.

**Updating:** do the same steps. Android will say "Do you want to update this app?" Tap
**Update**. Your data stays.

If Android ever says **"App not installed"** or "conflicts with an existing package" when
updating, it means the app's signing key changed (see "Honest limits" below). Long-press the
Kavana icon, tap **App info** then **Uninstall**, and install again. The pen keeps any
recordings it hasn't handed over yet, so nothing is lost from the pen.

### Turn on auto-sync ("walk in the door and it syncs")

1. Open Kavana and connect to your pen once the normal way (**Sync** or **Set up pen**).
   The first time, Android asks for **Nearby devices**: tap **Allow**. On Android 13 and
   newer it also asks about **notifications**: tap **Allow** (that's how you see "Syncing
   your pen…").
2. In Kavana's settings, turn on **Auto-sync**.
3. That's it. When the pen comes into range, Android wakes Kavana, a small notification
   **"Syncing your pen…"** shows for about a minute, then goes away. You don't have to open
   the app.
4. To check it worked, open Kavana: settings shows **Last auto-sync** with the time and what
   happened.

### Honest limits (please read)

* **Android decides when to look for the pen.** To save battery, Android scans slowly in the
  background. Usually it notices the pen within a minute or two of you coming home, but it
  can take longer, especially if the phone has been sitting untouched.
* **It won't sync twice in 20 minutes**, unless the pen says it has new recordings waiting.
  When the pen says it has nothing new, the phone only checks in every 6 hours. This keeps both
  batteries happy. A recording ends 5 minutes after you put the pen down, so expect the sync a
  few minutes after you get home, not the second you walk in.
* **Setting Kavana's battery to "Unrestricted" matters most.** Besides stopping Android from
  pausing it, it is what reliably lets Android start the sync while the app is closed.
* **Battery saver can stop it.** If your phone is in Battery Saver, or the phone maker has
  aggressive battery settings (Samsung, Xiaomi, OnePlus, Huawei especially), background
  sync may not run. Fix it like this:
  * **Most phones:** Settings → Apps → Kavana → Battery → choose **Unrestricted**
    (sometimes called "Don't optimize").
  * **Samsung:** also Settings → Battery → Background usage limits → make sure Kavana is
    **not** in "Sleeping apps" or "Deep sleeping apps", and add it to "Never sleeping apps".
  * **Xiaomi / Redmi:** Settings → Apps → Kavana → Battery saver → **No restrictions**, and
    turn on **Autostart**.
* **If you swipe Kavana away and then "Force stop" it** in App info, Android turns off its
  background scan until you open Kavana again. Just swiping it away from recent apps is fine.
* **If you turn Bluetooth off and on, or restart the phone**, Kavana re-arms itself after a
  restart. After turning Bluetooth off and on, open Kavana once to be safe.
* **Auto-sync needs Android 8 or newer.** Best on Android 12 and newer. On Android 10 and 11
  background Bluetooth scanning also needs the "location: allow all the time" permission,
  which this app does not ask for, so auto-sync may only work while the app is open there.
* **Updates and the signing key:** each build is signed with a key that GitHub keeps for us.
  If GitHub ever throws that key away (it can after a week with no builds), the next update
  won't install over the old one, and you'll need to uninstall and reinstall once (see above).
  **Before uninstalling**, open Kavana and check that settings shows **0 waiting to upload**:
  uninstalling deletes recordings that are on the phone but not yet on the server (the pen has
  already let go of them). To make the key permanent, a developer can save one as the
  `ANDROID_DEBUG_KEYSTORE_B64` secret in GitHub (Settings → Secrets and variables → Actions):
  a base64 of a keystore with alias `androiddebugkey`, passwords `android`. Best done before
  the first install.

---

## Part 2: For developers

### Folder layout (and why)

```
android/
  package.json            Capacitor 7 (exact versions pinned) + scripts
  package-lock.json
  capacitor.config.json   appId org.kavana.app, webDir ../web, native project in ./native
  bridge/ble-capacitor.js JS side of the Bluetooth bridge (same shape as the Web Bluetooth client)
  scripts/copy-bridge.mjs copies bridge/ble-capacitor.js to web/gen/ble-capacitor.js
  native/                 the Android Studio / Gradle project (made by `npx cap add android`)
    app/src/main/java/org/kavana/app/MainActivity.java   registers the plugin
    app/src/main/java/org/kavana/app/ble/                the native code (below)
```

Capacitor's own files live here (not at the repo root) so the web app, worker and tools keep
a clean root `package.json`. Capacitor's default would put the native project in
`android/android/`; `"android": {"path": "native"}` in `capacitor.config.json` names it
`android/native/` instead. The web app is not copied by hand: `npx cap sync android` copies
`../web` into `native/app/src/main/assets/public` (git-ignored).

**The bridge file must be inside web/ to load in the app.** Only `web/` ends up in the app, so
`npm run sync` first copies `bridge/ble-capacitor.js` to `web/gen/ble-capacitor.js` (`web/gen/`
is generated output). The web app should load it from `./gen/ble-capacitor.js`. It is only ever
loaded inside the app, so it doesn't matter that the Cloudflare Pages build lacks it (but
`tools/build.mjs` may copy it too).

### Build it

GitHub Actions does it on every push to `main` (`.github/workflows/android.yml`):
`node tools/build.mjs` → `npm ci` in `android/` → `npm run sync` → `./gradlew assembleDebug` in
`android/native` (JDK 21, Android SDK 35) → uploads `kavana.apk` as a build artifact. The
**latest-apk** release (what you download on the phone) is only updated when you start the
build by hand: Actions tab → **Android APK** → **Run workflow**. Every build signs the app with the key in the `ANDROID_DEBUG_KEYSTORE_B64` secret, so each
new APK installs as an update without losing data.

### Signing key

The key is never stored in this repo. To make your own (for example in a fork), on any computer
with OpenSSL:

```
openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 10000 -subj "/CN=Kavana Android"
openssl pkcs12 -export -in c.pem -inkey k.pem -name androiddebugkey -out signing.p12 -passout pass:android
```

Then add the base64 of `signing.p12` as the repository secret `ANDROID_DEBUG_KEYSTORE_B64`
(GitHub: Settings → Secrets and variables → Actions → New repository secret). Keep the file:
losing it means the next APK will not install over the old one.

On a computer with JDK 21 and the Android SDK: `cd android && npm ci && npm run build:apk`.

### The JavaScript interface

#### What the web app uses: `openPen()` (same shape as the Web Bluetooth client)

```js
// Pick the right implementation at runtime:
const ble = window.Capacitor?.isNativePlatform?.()
  ? await import("./gen/ble-capacitor.js")
  : await import("./ble-web.js"); // the Web Bluetooth version

const pen = await ble.openPen();            // native "Pick your pen" list
// or: await ble.openPen({ address: "AA:BB:CC:DD:EE:FF" })  // no list, connect directly

pen.address;                                 // "AA:BB:CC:DD:EE:FF" (save it for auto-sync)
pen.name;                                    // "Puck.js 1a2b" (null if you passed an address)
const stop = pen.onLine(text => { ... });    // each line from the pen, without "\n" or "\r"
pen.onState(state => { ... });               // "connecting" | "connected" | "ready" | "disconnected"
await pen.write("\x10KV.hello(" + Date.now() + ")\n"); // resolves after every packet is acknowledged
stop();                                      // stop that onLine callback
await pen.close();                           // disconnect and remove all listeners
```

`openPen()` asks for permissions first, and throws an `Error` with a plain-English message if
permission is refused, no pen is found in 20 s, the user taps Cancel, or connecting fails.
Writes from one page are sent in order. Lines are split on `\n`; everything (including
non-`@` lines) is passed through, the caller filters.

#### Everything else: `KavanaBle` (exported from the same file)

All return Promises. Errors reject with `{message, code}`.

| call | resolves with | notes |
|---|---|---|
| `requestPermissions()` | `{bluetooth, notifications, androidVersion, autoSyncSupported}` (booleans/number) | asks only for what's missing: Nearby devices (12+) or location (11 and older), notifications (13+) |
| `checkPermissions()` | same as above | never prompts |
| `scanAndPick({timeoutMs?})` | `{address, name}` | shows a native list of devices named `Puck.js…` or `Kavana…`. Codes: `CANCELLED`, `NOT_FOUND`, `BT_OFF`, `NO_PERMISSION` |
| `connect(address)` | `{mtu}` | connects, asks for MTU 185, turns on RX notifications. Code `BUSY` if a background sync is running |
| `write(data)` | nothing | string, split into (MTU − 3)-byte packets (at least 20), each waits for the write callback |
| `disconnect()` | nothing | |
| `addListener("line", ({text}) => …)` | `{remove()}` | every newline-terminated line on the NUS RX characteristic (6e400003-…) |
| `addListener("state", ({state}) => …)` | `{remove()}` | `connecting`, `connected`, `ready`, `disconnected` |
| `enableAutoSync({address, apiBase, apiKey})` | `{enabled: true}` | `apiBase` is the API root, e.g. `https://kavana.<you>.workers.dev/api`; the app POSTs to `apiBase + "/ingest"` |
| `disableAutoSync()` | `{enabled: false}` | |
| `lastAutoSync()` | `{enabled, address, apiBase, running, lastStartMs, lastEndMs, ok, message, sessionsSaved, uploaded, queued, lastSeenMs, scanError}` | never returns the API key. `null`/missing when unknown. `message` is plain English, show it as is |
| `syncNow()` | nothing | runs the background sync immediately (for testing) |

UUIDs: service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`, TX (write) `6e400002-…`, RX (notify) `6e400003-…`.

### How background sync works (docs/SPEC.md section 7)

* `enableAutoSync` saves the settings (SharedPreferences `kavana_autosync`) and calls
  `BluetoothLeScanner.startScan(filters = [pen address] OR [company 0x0590 data starting 0x4b], SCAN_MODE_LOW_POWER, PendingIntent)`.
  Android keeps that scan running even when the app is closed and wakes `ScanReceiver` when the
  pen advertises. `BootReceiver` re-registers it after a restart or app update; opening the
  app and finishing each sync re-registers it too.
* `ScanReceiver` only reacts to the saved pen address. It reads the pen's advert
  (company 0x0590, data `[0x4b, waitingSessions, recording?1:0]`) and decides:
  * waiting > 0: sync if the last one started 5+ minutes ago;
  * waiting = 0 and nothing queued for upload: sync at most every 6 hours (sets the clock, saves the pen's battery);
  * otherwise (pen didn't say, or uploads are queued): at most every 20 minutes.
  It also skips while a sync is running or the app itself is connected to the pen.
* `SyncService` (foreground, type `connectedDevice`, notification "Syncing your pen…") runs
  `PenSync` with a hard limit of 3 minutes (plus a watchdog), and always closes GATT:
  1. connect, MTU 185, enable notifications on RX (lines up to any length are buffered until `\n`);
  2. send `\x10KV.hello(<nowMs>)\n`, read `@H{…}`. If `rec` is true and `stillFor >= 60`, send
     `KV.stop()`, wait for `@S`, and say hello again;
  3. for each sid in `s` except `recSid` (if still recording): `KV.get("<sid>")`, collect `@M{meta}`, then per
     chunk n the `@D<n>,<k>,<base64>` pieces (joined in k order) and `@K<n>,<byteLength>,<crc32>`
     (length and `java.util.zip.CRC32` checked per chunk), then `@E<sid>,<chunkCount>` (count checked).
     `@X<sid>,recording|missing` = skip. One bad session is skipped (it stays on the pen), the rest continue;
  4. write `files/queue/<sid>-b<boot>-<ms>.json` containing exactly one upload item
     `{meta, chunksB64:[…], hello, phoneNowMs}` (written to .tmp, fsynced, renamed);
  5. only then send `KV.ack("<sid>")` and wait for `@A<sid>`;
  6. if not recording, `KV.time(<nowMs>)` and wait for `@T`;
  7. POST each queue file to `<apiBase>/ingest` as `{items:[item], pen:{hello}, phoneNowMs}` (one file
     per request, so the top-level copies always match the item) with `Authorization: Bearer <apiKey>`;
     the file is deleted only on HTTP 200. `phoneNowMs` is the phone's time **at the hello**, so the
     server's clock fix (SPEC section 5) stays right even for a delayed upload.
* Lines from the pen are cleaned of Espruino prompt characters (`>`, spaces) before matching `@`.

### Firmware contract this relies on

* The `@`-lines above (firmware/kavana.js `KV.hello/get/ack/time/stop`).
* The advert above. Without it the address filter and the 20-minute rule still work.

### Who this affects and what can go wrong

One user (the owner) installs this APK on his own phone. What can go wrong:
* A session is acked (deleted from the pen) before it's safely on the phone: guarded by
  writing and fsyncing the queue file before `KV.ack`.
* A queue file is deleted before the server has it: only deleted on HTTP 200.
* Background sync drains battery: low-power scan, 20-minute limit, 3-minute cap.
* An update won't install because the signing key changed: see "Honest limits".
