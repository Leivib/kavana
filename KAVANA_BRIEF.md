# Kavana build brief

You're building Kavana, a "Whoop for davening." A Puck.js v2.1 (Espruino) is taped to a capped pen I point with in my siddur (Tehillas Hashem, Chabad nusach). The pen records my davening on its own in shul (no phone there). When I get home my Android phone syncs it, and the app shows how I davened, day over day and week over week, plus words I marked to learn.

Set this folder up as a git repo. If GitHub is connected, create a private GitHub repo called kavana and push to it so I can also work on it from my phone.

A first version exists, built by another AI at https://kavana-app.sites.tab.bot. It proved the idea (the Puck records and the app syncs over Bluetooth), but the motion settings were guessed and are badly off: a 1-minute test logs 14 to 17 "marks" and 30 to 76 "lines a minute", and a real Shacharis didn't record because the start button press didn't register. Rebuild it properly here. Explain everything to me in very plain English, no jargon.

## PRIORITIES (work on all of these in parallel, in this order of importance)

### 1. RECORDING I CAN TRUST
- Puck firmware in this repo (firmware/), loaded onto the Puck from the app with a "Set up pen" button over Bluetooth (Nordic UART), saved to flash so it survives battery changes.
- Auto-start when I start pointing (steady motion about 20 seconds after being still). Auto-stop after 5 minutes still, back-dated to the last movement. The button is a backup: long press starts or stops, quick tap shows status (blue = recording, red = not). Clear lights: 1 second solid plus 3 blinks for start (green) and stop (red). No lights while I daven.
- Save battery: watch for motion at a low rate when idle, and use a higher rate only while recording. Report expected battery life on a CR2032. Target: at least a month.
- Store several sessions at once in the Puck's Storage, safe through battery bumps. Clear a session only after the app confirms it got it. Send the Puck's current clock at sync so the app can fix timestamps if the clock reset.
- Merge sessions less than 10 minutes apart. Drop sessions under 2 minutes.
- Done when 7 real davenings in a row record with correct start and end times.

### 2. MEASURE FIRST, THEN TUNE
- Data-logging mode: once a second, save a small summary (how much the pen moved, its peak, direction of the biggest sweep, whether it was still, any sharp spike, button events). Check require("Storage").getFree() and make it hold at least a full day. The app downloads the raw logs.
- I'll label real sessions ("35 min, marked twice, around Ashrei"). Write a script that replays recorded logs through the detection code, so line returns, drifts and double-tap marks are tuned against real data with automated tests. Never guess thresholds.
- Line return: at most one per 1.5 seconds, only on a sweep back the opposite way after moving along a line. Mark: a double tap (two short, sharp spikes 150 to 500 ms apart, with the pen nearly still before them), at least 3 seconds between marks.
- A "Calibrate pen" screen: I point along 10 lines, hold still, double tap twice, and it sets my personal thresholds.
- The sync summary shows raw counts next to final numbers (spikes seen, taps accepted, line returns rejected).
- Done when marks are 9 out of 10 right with almost no false ones, and line counts are within 15% of the truth on my labeled sessions.

### 3. WHERE IN DAVENING A MARK WAS
- The pen can't see the page, so this is an estimate. Build it as its own module with one input (session time and motion data) and one output (section, paragraph, confidence), so an audio or camera pen can plug in later.
- Shacharis starts at Hodu by default (a setting, with start points for Mincha and Maariv).
- Learn my personal timeline from confirmed marks (seconds after the start each section begins for me). Combine it with line returns since the start, compared against how many lines each section has in my siddur. Start from a rough default.
- Re-sync at anchor moments (Shemoneh Esrei = 3+ minutes standing still in the right window, Shema, Tachanun).
- After a sync, each mark is one small card with the best-guess section pre-selected and a confidence level. I tap ✓ or pick the right one. Then show only that section in small chunks so I can double-tap words to translate and save. Use siddur text from a source we're allowed to use (check Sefaria).
- Done when the guess is right 8 out of 10 times after two weeks.

### 4. A REAL ANDROID APP
- Host it as a website on Cloudflare Pages first, so I can use it in Chrome on my phone right away (Set up pen and sync over Bluetooth).
- Then an Android app (Capacitor or similar) built with GitHub Actions, so I can install the APK from my phone, with a background Bluetooth service that syncs the pen automatically when it's in range: I walk in the door and it syncs, no tap.
- Backend on Cloudflare Workers + D1. Import my history from the old app's Export CSV.
- Design: match https://claude.ai/artifact/UoJerNu4neGn2eM1QNhR3p exactly, dark and light, following the phone's setting. Whoop-style slate background (#1E2832 fading to #0E1216), cards #1A2128 with #29323B borders, Manrope font, three score rings (Shacharis, Mincha, Maariv), coach card, My Day, a detail screen with a score ring and metric rows (▲/▼ vs my last 30 days), the Week grid, and "What affects your kavana" from 3 quick yes/no questions after each sync (minyan, in bed before 11, phone before davening). Every screen fits a phone with no dead space. Hide any number that isn't valid yet. No "null%", no overlapping labels.
- Session tools in a ••• menu: Don't count this one, Delete, Change tefillah, How did it feel (1 to 5).

### 5. LEARNING LOOP
- Words to learn with translations, a quiz, a weekly coach summary based only on real data (never made up), and a focus word or line of the week.

## HOW TO WORK
- Start by reading the old app's code (https://kavana-app.sites.tab.bot/index.html and /app.js) for the Bluetooth sync protocol and Puck code, then improve on it. Don't copy its guessed thresholds.
- Keep PLAN.md with status for each priority, and TESTING.md with plain steps for someone holding a pen and a phone.
- When you need a key or account setting from me (Cloudflare API token, GitHub secret), give me exact click-by-click or tap-by-tap steps.
- After each change, tell me in 3 to 5 plain sentences what changed and what to test.
- Keep total hardware for the finished product under $50. The next prototype will likely be a Seeed XIAO nRF52840 Sense (motion sensor, microphone, Bluetooth, about $16) in a 3D-printed pen body, so keep the detection logic easy to move off the Puck.
