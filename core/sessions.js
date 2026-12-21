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
/** NOAA (simplified) sun position for a UTC day: [declination rad, equation of time min]. */
function sunDay(dateMs) {
  const d = new Date(dateMs);
  const g = (2 * Math.PI / 365) * (dayOfYear(d) - 1);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  return [decl, eqt, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())];
}
/** When the sun is `below` degrees under the horizon in the evening (0.833 = sunset). */
export function sunBelowMs(dateMs, lat, lon, below) {
  const [decl, eqt, day0] = sunDay(dateMs);
  const latR = lat * Math.PI / 180;
  const ha = Math.acos(Math.cos((90 + below) * Math.PI / 180) / (Math.cos(latR) * Math.cos(decl)) - Math.tan(latR) * Math.tan(decl));
  return day0 + (720 - 4 * (lon - ha * 180 / Math.PI) - eqt) * 60000;
}
/** Approximate sunset in ms, lat/lon in degrees. */
export function sunsetMs(dateMs, lat, lon) { return sunBelowMs(dateMs, lat, lon, 0.833); }
/** Midday (chatzos) in ms. */
export function chatzosMs(dateMs, lat, lon) { const [, eqt, day0] = sunDay(dateMs); return day0 + (720 - 4 * lon - eqt) * 60000; }

// New Haven, CT (the owner's shul); changeable in settings as lat/lon
export const HOME = { lat: 41.3083, lon: -72.9279, tz: 'America/New_York' };

/** Zmanim for the local day of startMs: chatzos (midday), shkiah (sunset), tzeis (nightfall, sun 6 deg down). */
export function zmanim(startMs, settings = {}) {
  const lat = settings.lat ?? HOME.lat, lon = settings.lon ?? HOME.lon;
  // compute for the LOCAL calendar day (the UTC day is already tomorrow in the evening)
  const [y, m, d] = localDate(startMs, settings.tz || HOME.tz).split('-').map(Number);
  const day = Date.UTC(y, m - 1, d, 12);
  return { chatzos: chatzosMs(day, lat, lon), shkiah: sunsetMs(day, lat, lon), tzeis: sunBelowMs(day, lat, lon, 6) };
}

/**
 * Guess from real zmanim (default New Haven, CT):
 * from 3 AM until chatzos -> Shacharis; chatzos until nightfall (tzeis) -> Mincha
 * (Mincha is often davened late, right up to nightfall); after nightfall -> Maariv.
 * Wrong guesses are fixed with one tap on the tefillah name.
 */
export function guessTefillah(startMs, settings = {}) {
  const tz = settings.tz || HOME.tz;
  const parts = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: tz }).formatToParts(new Date(startMs));
  const hour = +parts.find((p) => p.type === 'hour').value % 24;
  if (hour < 3) return 'Maariv';
  const z = zmanim(startMs, settings);
  if (startMs < z.chatzos) return 'Shacharis';
  return startMs < z.tzeis ? 'Mincha' : 'Maariv';
}

/** Local calendar date string (YYYY-MM-DD) for grouping into days. */
export function localDate(ms, tz = 'America/New_York') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
