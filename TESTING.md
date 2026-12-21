# Testing Kavana with a real pen and phone

Plain steps. You need: the Puck on the pen, a fresh CR2032, your Android phone with Chrome,
and the app open at your Kavana web address (or the installed app).

---

## 0. First time: put the new software on the pen ("Set up pen")

1. Open the app → tap your initial (top left) → **Settings**.
2. Tap **Set up pen**. Pick the device called **Puck.js …** (or **Kavana …** if it was set up before).
3. Keep the phone next to the pen until it says **Pen ready** (about 30 seconds).
   - This erases the old app's pen code and anything it had stored. Old history comes from
     the CSV import (step 7), not from the pen.
4. Check: quick-tap the pen's button. A **red** flash means "set up, not recording". 

If the pen ever stops responding or Set up pen stops part way: keep the phone right next to
the pen and tap **Set up pen** again. It works even when the Kavana software is broken or
missing, and your recordings on the pen are kept. If the phone can't find the pen at all,
take the battery out for 10 seconds, put it back, and try again.

## 1. Lights: what they mean

| You see | It means |
|---|---|
| Green on for 1 second, then 3 green blinks | Recording started |
| Red on for 1 second, then 3 red blinks | Recording stopped |
| Quick tap → short **blue** flash | It is recording |
| Quick tap → short **red** flash | It is not recording |
| Nothing at all while you daven | Normal. No lights while recording. |

## 2. Button test (2 minutes)

1. Hold the button about 1 second → green signal. (You don't have to let go first: it starts
   as soon as 1 second passes.)
2. Quick tap → blue flash.
3. Hold 1 second again → red signal.
4. Sync (step 5). This recording is under 2 minutes, so the app drops it on purpose. ✔

## 3. Auto start / auto stop test (10 minutes)

1. Leave the pen still on the table for 1 minute.
2. Pick it up and point along lines in the siddur as you normally do.
3. After about 20 seconds of pointing you should see the **green** signal.
4. Keep pointing for 3 minutes, then put the pen down and don't touch it.
5. About **5 minutes later** you'll see the **red** signal.
6. Sync. The recording should start about when you picked up the pen and end when you put it
   down (not 5 minutes later). Write down both times on paper to compare.

## 4. Calibrate the pen (5 minutes, do this once, and again if you move the Puck on the pen)

Settings → **Calibrate pen**, then follow the screen:
1. Point along **10 lines**, sweeping back to the start of each line like normal.
2. Hold the pen **still** for 5 seconds.
3. **Double tap** the page twice (tap-tap … pause … tap-tap).
The screen shows what it measured in plain words and saves your personal settings to the pen.
If it says something was too weak (for example "only 6 returns were seen"), do it again.

## 5. Sync

- **Chrome on the phone:** open the app → tap the pen icon (top right) → **Sync**. Pick the pen.
- **Android app with auto-sync on:** just walk in with the pen; within a few minutes you get a
  "Pen synced" notification.
After a sync you'll see a summary: what the pen sensed next to what was counted, e.g.
"Spikes seen 23 → taps 6 → marks 2" and "Sweeps 180 → 31 rejected → 149 lines".

## 6. Data for tuning (the important part for the next two weeks)

The detection rules start with rough values. They get good by tuning on your real davening.

1. Settings → turn on **Data-logging mode** (stores a summary every second). On simulated
   motion the pen then holds roughly 1½–2½ hours; the real figure shows in Settings after a
   sync ("room for about N hours"). Sync every day while it's on.
2. After davening, sync, open the session → **•••** → **Label for tuning** and fill in what you
   know: how long it really was, how many marks you made, and roughly where.
   Example: "35 min, marked twice, around Ashrei".
3. For line counting, do a few **page tests**: point along exactly one page and write how many
   lines it has. Label it "lines: 22".
4. When you have about 10 labeled sessions and 5 page tests, run tuning (I'll do this with you):
   Settings → **Export backup**, copy the file to the computer, then
   `node tools/labeled-from-backup.mjs <the backup file>` and `node tools/tune.mjs data/private/labeled/`.
   It prints whether the targets are met: **marks 9 out of 10 right** with almost no false
   ones, and **lines within 15%**.

## 6½. Check the pen's storage once (important)

After a few days of record → sync → record, look at Settings → pen storage after each sync.
"Room for about N hours" should go back up after every sync (the pen tidies its memory and
restarts itself quietly after a sync when it's getting full). If it keeps going down, tell me:
that's a known risk on the real Puck that the computer tests can't show.

## 6¾. Back up

Everything is saved on the phone only. Settings → **Export backup** once a week (save it to
Google Drive or email it to yourself). On a new or cleared phone: Settings → **Import backup**.

## 7. Bring over the old app's history

Old app → **Export CSV** → save the file. New app → Settings → **Import old CSV** → pick the
file. Old sessions show with their times and your 1–5 rating. They have no Kavana % (the old
pen's numbers were not trustworthy), so they don't affect your averages.

## 8. The 7-day check ("recording I can trust")

For 7 davenings in a row, write on paper the time you started and finished. After syncing,
compare with the app. Pass = every one recorded, and start/end within about a minute.
Note any miss with what happened (battery changed? button pressed? pen left in a bag?).

## 9. Marks and where they were

1. During davening, double tap a word you want to learn (tap-tap, quick).
2. After sync, each mark shows as a small card with a guess like "Ashrei · Likely".
3. Tap ✓ if right, or pick the right section. The guess learns from your answers.
4. The section text appears in small pieces; double tap a word to see its meaning and save it.
Target: after two weeks, the guess is right 8 out of 10 times.

---

## For the computer (no pen needed)

```
npm install
npm test
```
Runs everything against a simulated pen, including the real firmware inside a fake Puck:
auto start/stop, button, battery bump, storage size, sync, and the detection rules.
The simulated motion is made up, so passing these tests proves the code works, not that the
thresholds are right for you. Only your labeled sessions prove that.
