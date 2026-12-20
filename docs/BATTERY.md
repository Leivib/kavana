# How long will the coin battery last?

**Short answer: about 2½ to 4 months on a CR2032, if the pen records about 1½ hours a day.
That is an estimate from data sheets, not a measurement yet.** The pen reports its battery
level at every sync, so after two or three weeks the app can show the real rate.

## Where the power goes

| What | Current (estimate) | Hours a day | Charge a day |
|---|---|---|---|
| Waiting (Bluetooth advertising once a second, checking motion 1.6 times a second) | about 25–40 µA | 22.5 | 0.6–0.9 mAh |
| Recording (motion sensor + gyro at 26 per second, our code running on each sample) | about 0.5–0.8 mA | 1.5 | 0.75–1.2 mAh |
| Syncing with the phone (a minute or two of Bluetooth connection) | about 1–2 mA | 0.05 | ~0.1 mAh |
| **Total** | | | **about 1.5–2.2 mAh a day** |

A CR2032 holds about 220 mAh, but coin cells give less when drawn in bursts, so plan on
about 150–200 mAh usable: **150 ÷ 2.2 ≈ 70 days at worst, 200 ÷ 1.5 ≈ 130 days at best.**
That clears the one-month target with room to spare.

## What the firmware does to save power

* While waiting it uses the motion sensor's low-power mode (1.6 checks a second, no gyro).
* It only switches to 26 checks a second (with the gyro) while recording.
* Bluetooth advertises once a second instead of the default ~2.7 times a second.
* No lights except the start/stop signals and when you tap the button.

## If it drains faster than this

* Turn the gyro off while recording: `KV.cfg({gyro:0})` (Settings has this as
  "Save battery: no gyro"). Line counting then becomes less reliable, so only do this
  after tuning shows line returns still work without it.
* Check the app's battery chart: a steady drop while idle points at advertising or a
  stuck recording; drops only on davening days point at recording.

## Sources for the numbers

Espruino's Puck.js power notes (idle and advertising current), the LSM6DS3TR-C data sheet
(accelerometer low-power and gyro currents) and typical nRF52832 CPU current while running
JavaScript. These vary by board and firmware version, which is why the app measures the
real drain from the battery readings it collects at each sync.
