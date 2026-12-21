# Kavana – notes for Claude

Kavana is a "Whoop for davening": a Puck.js taped to a pen records how Leivi davens, and a
phone app (web on Cloudflare Pages + Android APK) shows it. Read `KAVANA_BRIEF.md` (the
owner's brief), `PLAN.md` (status) and `docs/SPEC.md` (how the parts talk) first.

## Layout
- `core/` shared logic. `core/features.js` runs ON THE PEN: ES5 only (no arrows, let/const,
  classes, template strings). Everything else is ESM used by web, worker and tests.
- `firmware/kavana.js` pen firmware; `tools/build.mjs` joins it with `core/features.js`.
- `web/` the app (plain ES modules), `worker/` Cloudflare Worker + D1, `android/` Capacitor.
- `tools/` simulator, replay, tune, siddur generator. `test/` runs with `npm test`.

## Rules
- The pen only measures; strict decisions live in `core/detect.js` so they can be re-run.
- Never guess thresholds. Starter values are marked as such; real ones come from
  calibration (`core/calibrate.js`) or `tools/tune.mjs` on labeled real sessions.
- Never show a number that is not valid yet (null -> hidden). Coach text only from real data.
- Explain changes to Leivi in very plain English, no jargon.
- Test firmware changes in the fake Puck (`test/espruino-mock.mjs`) before loading a real pen.

## Who this affects and what can go wrong
One user: Leivi, davening with the pen in shul, syncing at home. What can break:
- **Lost recordings**: a firmware bug can stop recording or corrupt flash; a sync that acks
  before the phone saved the data deletes it from the pen. Acks must stay after a verified save.
- **A bricked or silent pen**: code in Storage runs at every power-up. "Set up pen" erases
  `.boot0` first, writes the firmware to `kvfw`, checks its CRC, and only then writes a
  one-line `.boot0` that runs it, so a cut-off copy never runs. Recovery = run Set up pen
  again (it sends Ctrl-C over the Bluetooth console). Holding the button at power-up probably does
  NOT skip `.boot0` on a Puck (from reading Espruino source; not tested).
- **Flash compaction**: never call `Storage.compact()` while the firmware runs (its code lives
  in flash). `KV.tidy()` compacts and `load()`s after a sync; verify on the real Puck.
- **Wrong numbers that look right**: thresholds tuned on synthetic data, a clock that was
  reset, or a mark placed in the wrong section. Show confidence, keep raw data, allow fixes.
- **Battery**: the target is at least a month on a CR2032; recording at a high rate all the
  time would drain it in days.
- **Privacy / open source**: the repo is meant to be public. Data lives on the phone
  (web/local/backend.js runs worker/src/app.js on sql.js); the server is optional backup and
  needs the Bearer key. Never commit keys, signing keys (use the ANDROID_DEBUG_KEYSTORE_B64
  secret), Cloudflare IDs (wrangler.toml keeps REPLACE_WITH_D1_ID), or anything from
  data/private (keys, field reports, real sessions).
- **Phone storage** is now the main copy: Chrome can clear it (we ask for persistent storage),
  two open tabs must not overwrite each other (version check + Web Lock in
  web/local/backend.js), Import replaces data (keeps `db-before-import` and re-adds the phone's
  own raw recordings), and the server keeps ONE backup (it refuses a smaller one without `force`).
  Remind him to Export backups.
- Deploys (Cloudflare, GitHub Releases) are confirmed with Leivi first.
