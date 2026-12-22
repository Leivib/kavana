# Kavana plan and status

Status words: **Built** = written and tested on the computer · **Needs pen** = can only be
proven with the real pen · **Waiting on you** = needs an account, key or real data from you.

Last updated: 2026-12-22.

## The goal (Leivi, 2026-12-22) — check every change against this

"Hold the pen, daven, and it tracks where I spaced out, where I went off, where I was speaking
other stuff, and I can double tap where I didn't understand." The camera is only for when I want
to concentrate on one section or learn the meaning of the words. Don't lose sight of the goal.

In short, every davening answers: **Was I focused? Did I space out? Did I start talking or get
disturbed?** Plus: **what do I want to work on** (meaning of the words, deeper meaning), and
see all of it **every day and every week** (Today and Week screens).

| What he wants | What can tell it | Where it stands |
|---|---|---|
| Where I spaced out | Pen: stopped pointing for 20+ s mid-davening (a still pen, not a wandering mind; standing for Kaddish/Kedusha can look the same) | Detected; shown as dots on the focus chart (when), and placed in a section but the section is **not shown on screen yet** (where). 20 s is a guess until checked against his notes. |
| Where I went off (lost my place) | Pen: pace and line returns compared with his normal timeline | Not built as its own signal. |
| Where I was talking about other things | Not this pen (the Puck has no microphone, and no phone in shul). Needs the planned new pen with a mic (XIAO nRF52840 Sense), deciding only "talking or not" on the pen without keeping the sound. Costs battery. | Not built. Telling talking from davening out loud is untested. Audio tests so far: phone speech-to-text gets his davening wrong (2 short tries). Open question. |
| Double tap where I didn't understand | Pen: double tap = mark, placed in a section, words to learn | Built, **Needs pen**: tap settings are guesses until a real tap recording; placement is an estimate. |
| Concentrate on one section / meaning of the words | Camera, on demand, not during all of davening | Parked. One early test read a word right, others wrong. |

## 1. Recording I can trust — Built, Needs pen

| Item | Status |
|---|---|
| Pen software in `firmware/`, loaded by "Set up pen" over Bluetooth, saved so it survives battery changes (`.boot0`) | Built. Tested inside a fake Puck on the computer. |
| Auto-start after ~20 s of steady pointing (start time back-dated to the first movement) | Built, tested in the fake Puck |
| Auto-stop after 5 min still (end time back-dated to the last movement) | Built, tested. The fake Puck caught a crash here that the first version had. |
| Button: hold 1 s = start/stop (acts at 1 s, while still held); quick tap = blue/red status | Built, tested |
| Lights: 1 s solid + 3 blinks, green start / red stop, nothing while davening | Built |
| Low power: 1.6 checks/s when idle, 26/s + gyro only while recording, slow advertising | Built. Estimate 2½–4 months on a CR2032 (`docs/BATTERY.md`). Real drain shows after a few syncs. |
| Several sessions stored at once, safe through battery bumps (written to flash at least every 30 s), cleared only after the phone confirms | Built, tested (battery bump test) |
| Pen clock sent at sync; times fixed if the clock reset | Built, tested (3 cases) |
| Merge sessions < 10 min apart (e.g. a long Shemoneh Esrei), drop < 2 min | Built, tested |
| Flag recordings that look like the pen being carried, not davening | Built, tested |
| Field report 2026-12-21 lessons: per-minute caps on stored events, "essentials only" when space is low, a stop that always finishes (red light) even with storage full, 45-minute heavy-jitter desk test, 9-minute chazaras pause joined into one davening | Built, tested (2026-12-21) |
| **Done when:** 7 real davenings in a row with right start/end times | **Needs pen** – see TESTING.md step 8 |

## 2. Measure first, then tune — Built, Waiting on your labeled sessions

| Item | Status |
|---|---|
| Data-logging mode: summary every second (movement, peak, sweep direction, still, spike, button) | Built. On simulated motion, roughly 1½–2½ hours fit (normal mode 4–5½ hours), assuming ~30 KB free. **Not yet checked on the real Puck**: the pen reports its real free space at each sync. |
| App downloads raw logs; server keeps them so everything can be re-run | Built (worker stores raw; `/api/reprocess`) |
| Replay tool (`tools/replay.mjs`) and tuning tool (`tools/tune.mjs`) with automated targets | Built; tried on synthetic examples |
| Line return: max one per 1.5 s, only a fast sweep back after moving along the line | Built (`core/detect.js`) |
| Mark: two sharp spikes 150–500 ms apart, pen nearly still first, ≥ 3 s between marks | Built |
| "Calibrate pen" screen: 10 lines, hold still, two double taps → your personal thresholds | Built (`core/calibrate.js` + app screen). Tested on a simulated "different person". |
| Sync summary shows raw counts next to final numbers | Built |
| **Done when:** marks 9/10 right with almost no false ones; lines within 15% on labeled sessions | **Waiting on you**: about 10 labeled sessions + 5 page tests (TESTING.md step 6) |

Honest note: the starting thresholds are rough. All tests so far use made-up (simulated)
motion, which proves the code works, not that the numbers fit your hand. Calibration and
tuning on your real recordings are what make them right.

## 3. Where in davening a mark was — Built, Needs two weeks of your confirmations

| Item | Status |
|---|---|
| Separate module, one input → one output (`core/position.js`), ready for a mic/camera pen | Built |
| Default start: Shacharis at Hodu; Mincha at Ashrei; Maariv at Vehu Rachum (settings) | Built |
| Section sizes measured from Sefaria's Weekday Siddur Chabad (Monday/Thursday aware) | Built (`tools/gen-siddur.mjs`) |
| Anchors: Shemoneh Esrei (3+ min still), Shema (covering eyes), Tachanun | Built |
| Learns your timeline from confirmed marks | Built |
| One card per mark, best guess + confidence, ✓ or pick; then the section text in small pieces; double tap a word to translate and save | Built in the app (text and word meanings come live from Sefaria) |
| **Done when:** right 8 out of 10 after two weeks | **Needs your confirmations** |

## 4. A real Android app — Built, Waiting on you for accounts

| Item | Status |
|---|---|
| Web app (Chrome on Android, Set up pen + Sync over Bluetooth) | Built |
| Design matching the Kavana design canvas, dark/light follows the phone | Built |
| Cloudflare Worker + D1 backend, old CSV import | **Live** since 2026-12-21: server https://kavana-server.leivib.workers.dev (database kavana-v2), app https://kavana.leivib.workers.dev. The old app's server (kavana-api) is untouched. Updates: GitHub → Actions → Test and deploy → Run workflow (needs the 3 secrets), or `wrangler deploy` from this PC. |
| Android APK built by GitHub Actions, installable from the phone | Built and **compiles on GitHub** (2026-12-20). Not yet installed on a phone. To publish it to Releases: Actions → Android APK → Run workflow. |
| Background sync when you walk in (no tap) | Built in the APK. Android may delay it; set the app's battery to "Unrestricted" (`android/README.md`). |
| Session ••• menu: Don't count this one, Delete, Change tefillah, How did it feel (1–5), Label for tuning | Built |

## Phone-only and open source (2026-12-21)

| Item | Status |
|---|---|
| App works with no server and no key: data saved on the phone (same server code, run on the phone with sql.js) | Built, tested (browser + automatic tests) |
| Export / Import backup file | Built, tested (round trip) |
| Optional "Back up to my server" (+ Android background-sync recordings picked up from the server) | Built, tested against a local server |
| Repo ready to be public: history cleaned (signing key, database ID, field report) and pushed to a fresh repo (old commits can't be opened by link), MIT license, README | Done; making it public is your click |
| Safety: two open copies can't overwrite each other; an empty phone can't wipe the server backup; Import keeps an undo copy and re-adds the phone's own recordings; storage protection asked for | Built, tested |

## 5. Learning loop — Built

Words with meanings (Sefaria dictionary), quiz, weekly coach summary from real data only,
focus word of the week.

## Hardware budget

Puck.js v2.1 (~$40) + CR2032 (~$1) + pen. Next prototype: Seeed XIAO nRF52840 Sense (~$16) in a
3D-printed body. The measuring code (`core/features.js`) is plain, small JavaScript with no
Puck-specific parts, so it ports to the XIAO (in C or in Espruino) as is; everything else
already runs on the phone/server.

## Next steps
1. You: Cloudflare token + D1 (worker/README.md), GitHub secrets → automatic deploys.
2. You: install the APK from GitHub Releases, Set up pen, Calibrate.
3. Two weeks of data-logging + labels → tune → turn data-logging off.
