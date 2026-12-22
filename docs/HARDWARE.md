# Kavana: what it takes (hardware and build list)

Written 2026-12-22 for anyone helping build Kavana. Prices, sizes and battery numbers marked
"check" are estimates from product pages and data sheets, not measured.

## The goal (Leivi's words)

Hold the pen and daven. Every davening should answer:
1. **Was I focused?**
2. **Did I space out?**
3. **Did I start talking or get disturbed?**

Plus: double tap where I didn't understand, so I know **what to work on** (meaning of the
words, deeper meaning), and see it all **every day and every week**.

Not needed: writing out the whole davening word by word. The camera is only for when I want
to concentrate on one section or learn the meaning of the words, not during all of davening.

## What already exists (this repo, live at kavana.leivib.workers.dev)

- Pen software for the Puck.js (`firmware/`), loaded from the app with "Set up pen".
- Phone app: Today and Week screens, each recording's focus chart, double-tap marks with a
  best-guess section, Words to learn with meanings from Sefaria. Data stays on the phone.
- How pen and phone talk: `docs/SPEC.md`. Battery math for the Puck: `docs/BATTERY.md`.
- **Not yet proven on the real pen**: tap and spacing-out settings are starter guesses until
  real recordings are labelled. Status of every part: `PLAN.md`.

## What each question needs

| Question | What can tell it | Hardware |
|---|---|---|
| Focused or spaced out? | The pen's motion: pointing along lines vs stopped for 20+ seconds mid-davening (20 s is a guess). It measures a **still pen**, not a wandering mind: standing for Kaddish or Kedusha looks the same, and pointing while thinking of other things looks focused. Untested on real davening. | Motion sensor. The Puck he has measures this. |
| Where I went off (lost my place)? | Pen pace and line returns compared with his usual timeline | Motion sensor (have it). **Not built.** |
| Talking or disturbed? | A microphone deciding, every second, "talking or not" (and if possible "davening or other talk") on the pen itself. **Untested**: telling davening out loud from talking may be hard. | Microphone. **The Puck has none, and there is no phone in shul**, so this needs the new pen. |
| What to work on | Double tap **on the pen body** (felt by the motion sensor, not the button; the button is only start/stop/status), placed at a best-guess section, then learn it in the app. Tap settings are guesses until real recordings. | Motion sensor (have it). |
| Focus on one section / meaning | Phone camera, on demand, at home | The phone (have it). |
| Every day / every week | The app | The phone (have it). |

## Hardware

### Now: no purchase needed
- Puck.js v2.1 (has it) + CR2032 coin cell, taped to a capped pen. Motion only, no
  microphone. Battery estimate 2½–4 months (`docs/BATTERY.md`).
- Android phone with Chrome (has it).

### Next pen, only for "talking or disturbed" (all prices and sizes: check)

| Part | Why | About |
|---|---|---|
| Seeed Studio **XIAO nRF52840 Sense** | Same Bluetooth chip family as the Puck, plus a built-in microphone and a 6-axis motion sensor, and a battery charger on board. Tiny (about 21 × 18 mm). | $16 |
| Small rechargeable lithium battery (single cell, 3.7 V, roughly 100–150 mAh, **with a built-in protection circuit**, small enough for a pen body) | A coin cell is too weak for a microphone listening all davening. Must suit the XIAO's built-in charger. | $5–8 |
| One small push button | Backup start/stop, like the Puck's button | $1 |
| Pen body: 3D-printed tube or a sleeve on an existing pen | Holds board, battery, button; USB-C port reachable for charging | $0–10 |
| USB-C cable | Charging | have |
| **Total** | Brief's limit: under $50 | **about $25–35** |

Trade-offs to know before buying:
- **Thickness**: the board alone is about 21 × 18 mm; a normal pen is about 10 mm across. With
  battery and button the pen will be marker-thick or more. He points with it in a siddur.
- **Charging**: listening all the time uses far more power than the Puck. Expect to charge it
  (how often: to measure, not known yet), not a coin cell that lasts months.
- **Privacy**: the pen must decide "talking or not" by itself and keep only that yes/no per
  second, never the sound. Other people in shul are near it.
- **Software port**: the XIAO Sense's motion sensor is, as far as we know, the same chip family
  as the Puck's (LSM6DS3, check), so the motion code and settings should carry over, though the
  new mounting changes the feel. The measuring code (`core/features.js`) is small plain
  JavaScript and ports as is. Whether Espruino runs well on this board, or the pen code is rewritten in C
  (Arduino or Zephyr), is to check.

## Build list (in order)

1. **Prove the Puck on real davening** (together with step 2): Leivi davens with the pen for a few days and notes
   where he really spaced out and where he double tapped. Compare with the app, then adjust
   the settings from that data (no guessed numbers).
2. **Show where he spaced out** (which section) on each recording. The app already works it
   out; it isn't on screen yet. Shown as a best guess until step 1 checks it.
3. **Test the talking idea cheaply before buying hardware**: record clips of him davening out
   loud, davening quietly and talking, **with real shul background** (chazzan, people around
   him), held at hand height, because a pen mic hears everyone. Check whether a **simple
   loudness/voice check that could run on the pen's chip** tells them apart (not Whisper or phone
   speech-to-text: they can't run on the pen). A few clips give a first hint, not a verdict. Keep
   the clips in `data/private/`, never in this public repo. If it can't tell, the new pen isn't
   worth it yet.
4. **New pen** (only if step 3 works): XIAO Sense build, same sync protocol as `docs/SPEC.md`
   plus one new per-second value (talking yes/no), so the app barely changes.
5. **Camera for meaning of the words** (later, at home, on demand): point at a section, get
   the meaning of its words.

## Rules for anyone building it

- One app: this repo. Don't start a parallel build; the brief asked for this rebuild because
  the first one's settings were guessed (`KAVANA_BRIEF.md`).
- The pen only measures; decisions live in `core/detect.js` so they can be re-run.
- Never guess thresholds: they come from Leivi's labelled real recordings.
- Never show a number that isn't valid yet.
- Never store or send sound from shul.
- Explain everything to Leivi in very plain English.
