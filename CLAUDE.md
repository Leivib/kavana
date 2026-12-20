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
- **A bricked or silent pen**: bad code in `.boot0` runs at every power-up. Keep the button
  and Bluetooth working; recovery is holding the button while inserting the battery
  (Espruino skips saved code), then "Set up pen" again.
- **Wrong numbers that look right**: thresholds tuned on synthetic data, a clock that was
  reset, or a mark placed in the wrong section. Show confidence, keep raw data, allow fixes.
- **Battery**: the target is at least a month on a CR2032; recording at a high rate all the
  time would drain it in days.
- **Privacy**: davening history and the API key. The Worker needs the Bearer key; never
  commit keys; the CSV import holds his old history.
- Deploys (Cloudflare, GitHub Releases) are confirmed with Leivi first.
