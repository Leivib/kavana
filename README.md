# Kavana

**A "Whoop for davening."** A small Bluetooth motion sensor taped to the pen you point with in
your siddur records how you daven: when you started and finished, how steadily you moved
through the lines, where you paused, and words you double-tapped to learn later. Your phone
shows it day over day and week over week.

Open the app: **https://kavana.leivib.workers.dev** (Chrome on Android).
No account, no key, no server needed: everything is saved on your phone.

> Status: early. The recording and syncing are tested on the computer with a simulated pen;
> the motion thresholds still need tuning on real davening. See [PLAN.md](PLAN.md).

## Parts (about $45)

| Part | Price | Notes |
|---|---|---|
| [Puck.js v2.1](https://www.espruino.com/Puck.js) | ~$40 | Bluetooth + motion sensor + button + lights, runs JavaScript |
| CR2032 coin battery | ~$1 | Lasts roughly 2½–4 months (estimate, [docs/BATTERY.md](docs/BATTERY.md)) |
| A pen with a cap | – | You point with the capped tip, so it never marks the siddur |
| Tape or a small clip | – | To hold the Puck on the pen |
| Android phone with Chrome | – | Chrome on Android can talk to the pen over Bluetooth |

## Set up a pen (10 minutes)

1. Tape the Puck.js to the pen, near the top, and put in the battery.
2. On your Android phone, open the app link above in **Chrome**. Turn on **Bluetooth** and **Location**.
3. Tap the circle at the top left → **Settings** → **Set up pen**, and pick **Puck.js…** from
   the list. Keep the phone close for about 30 seconds until it says the pen is set up.
4. Button test: a quick tap shows **red** (not recording). Hold 1 second: **green**, on for 1 second, then
   3 blinks (recording). Hold 1 second again: **red**, on for 1 second, then 3 blinks (stopped).
5. Optional but recommended: Settings → **Calibrate pen** (point along 10 lines, hold still,
   double tap twice) so it learns how *you* point.

Then just daven. The pen starts by itself after about 20 seconds of pointing and stops after
5 minutes of stillness. At home, open the app and tap **Sync now**.

More detail: [TESTING.md](TESTING.md).

## Your data

Everything (sessions, stats, words) lives in your phone's browser storage. Use
**Settings → Export backup** now and then, and **Import backup** to bring it back on a new or
cleared phone. If you run your own server you can also turn on **Back up to my server**.

## How it is built

| Folder | What |
|---|---|
| `firmware/` | Pen software (Espruino JavaScript). The pen only *measures*: small per-second summaries and "maybe" events. |
| `core/` | Shared logic: decoding, detection rules (line returns, double-tap marks, drifts), where in davening a mark was, scores. `core/features.js` also runs on the pen. |
| `web/` | The app (plain HTML/JS, works offline). It runs the server code below on the phone with [sql.js](https://sql.js.org). |
| `worker/` | The same API as an optional Cloudflare Worker + D1 server (for backups and the Android background sync). |
| `android/` | Android app (Capacitor) with background sync, built by GitHub Actions. |
| `tools/` | Simulator, replay and tuning tools, siddur size generator. |

```
npm install
npm test        # runs the real pen firmware in a simulated Puck, plus all the logic and server tests
node tools/local-server.mjs   # the whole app on http://localhost:8790
```

How the parts talk: [docs/SPEC.md](docs/SPEC.md).

## Credits

- Siddur text and word meanings come live from [Sefaria](https://www.sefaria.org)
  ("Weekday Siddur Chabad", Hebrew text from Wikisource). Only section sizes are stored here.
- [sql.js](https://github.com/sql-js/sql.js) (MIT) for the on-phone database.
- [Espruino](https://www.espruino.com) for Puck.js.

## License

[MIT](LICENSE)
