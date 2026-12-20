// Session timing: fix the pen's clock, merge close sessions, drop tiny ones,
// and guess which tefillah a session was.

export const SANE_SEC = 1704067200; // 2024-01-01: a pen clock before this was reset

/**
 * Turn a session's pen times into real times.
 * meta: {boot, t0, first, last, t1}; hello: {now, boot}; phoneNowMs: phone clock at hello.
 * returns {offsetMs, timeUnknown, reason}
 */
export function fixClock(meta, hello, phoneNowMs) {
  const offsetMs = phoneNowMs - hello.now * 1000;
  if (meta.boot === hello.boot) {
    // same power-up: the pen's clock has run continuously since then, so the
    // difference between the phone and the pen now is the right correction
    return { offsetMs, timeUnknown: false, reason: 'same-boot' };
  }
  if (meta.t0 >= SANE_SEC) {
    // recorded before a battery change, but the clock had been set: trust it
    return { offsetMs: 0, timeUnknown: false, reason: 'clock-was-set' };
  }
  // recorded with a reset clock, and the pen has restarted since: we cannot know when
  return { offsetMs: 0, timeUnknown: true, reason: 'battery-changed-twice' };
}

/**
 * Merge sessions less than gapMin apart, then drop those shorter than minMin.
 * list: [{startMs, endMs, ...}] -> [{startMs, endMs, parts:[original...]}]
 */
export function mergeSessions(list, { gapMin = 10, minMin = 2 } = {}) {
  const sorted = list.filter((s) => s.startMs != null && s.endMs != null).sort((a, b) => a.startMs - b.startMs);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.startMs - last.endMs < gapMin * 60000) {
      last.endMs = Math.max(last.endMs, s.endMs);
      last.parts.push(s);
    } else out.push({ startMs: s.startMs, endMs: s.endMs, parts: [s] });
  }
  return out.filter((s) => s.endMs - s.startMs >= minMin * 60000);
}

// ---- tefillah guess from the time of day (sunset-aware) ----
function dayOfYear(d) { return Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000); }
/** Approximate sunset in ms (NOAA simplified), lat/lon in degrees. */
export function sunsetMs(dateMs, lat, lon) {
  const d = new Date(dateMs);
  const n = dayOfYear(d);
  const g = (2 * Math.PI / 365) * (n - 1);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const latR = lat * Math.PI / 180;
  const ha = Math.acos(Math.cos(90.833 * Math.PI / 180) / (Math.cos(latR) * Math.cos(decl)) - Math.tan(latR) * Math.tan(decl));
  const minutesUTC = 720 - 4 * (lon - ha * 180 / Math.PI) - eqt;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + minutesUTC * 60000;
}

/**
 * settings: {lat, lon, tz}. Before local noon -> Shacharis, before sunset+15 min -> Mincha, else Maariv.
 * (Mincha before 12:00 or Maariv after midnight are fixed with "Change tefillah".)
 */
export function guessTefillah(startMs, settings = {}) {
  const tz = settings.tz || 'America/New_York';
  const lat = settings.lat ?? 40.7, lon = settings.lon ?? -74.0;
  const parts = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: tz }).formatToParts(new Date(startMs));
  const hour = +parts.find((p) => p.type === 'hour').value % 24;
  if (hour >= 3 && hour < 12) return 'Shacharis';
  if (hour < 3) return 'Maariv';
  let ss = sunsetMs(startMs, lat, lon);
  // sunsetMs uses the UTC date; if that lands on the wrong day, step by a day
  if (ss - startMs > 18 * 3600e3) ss -= 86400e3; else if (startMs - ss > 18 * 3600e3) ss += 86400e3;
  return startMs < ss + 15 * 60000 ? 'Mincha' : 'Maariv';
}

/** Local calendar date string (YYYY-MM-DD) for grouping into days. */
export function localDate(ms, tz = 'America/New_York') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
