// Reads the old Kavana app's "Export CSV". Tolerant: column names are matched loosely,
// quoted fields work, and unknown columns are kept aside (never shown or scored).
//
// Old app columns seen: date_et, tefillah, start_time, end_time, duration_min, concentration (1-5).
// Returns [{date, tefillah, startMs, endMs, minutes, rating, legacy:{...other columns}}].

const ALIASES = {
  date: ['dateet', 'date', 'day', 'localdate'],
  tefillah: ['tefillah', 'tefilla', 'tefila', 'prayer', 'type', 'davening'],
  start: ['starttime', 'start', 'startet', 'started', 'startedat', 'begin'],
  end: ['endtime', 'end', 'endet', 'ended', 'endedat', 'finish'],
  minutes: ['durationmin', 'duration', 'minutes', 'mins', 'durationminutes', 'lengthmin'],
  rating: ['concentration', 'rating', 'feeling', 'kavana', 'focus'],
};

const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

export function splitCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

// Offset of a time zone from UTC at a given moment, in ms (e.g. New York in winter: -5 h).
function tzOffsetMs(utcMs, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - utcMs;
}

// Wall-clock time in a time zone -> ms since 1970 UTC.
export function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz); // second pass handles the daylight-saving edge
  return t;
}

function parseDate(v) {
  const s = String(v || '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return { y: +m[1], mo: +m[2], d: +m[3] };
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s); // US style 12/20/2026
  if (m) return { y: m[3].length === 2 ? 2000 + +m[3] : +m[3], mo: +m[1], d: +m[2] };
  return null;
}

// "6:45", "06:45:10", "6:45 AM", "18:05", or a full date-time.
function parseTime(v, date, tz) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/\d{4}-\d{2}-\d{2}[T ]\d/.test(s)) {
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
      const t = Date.parse(s.replace(' ', 'T'));
      return Number.isFinite(t) ? t : null;
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
    return m ? zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0), tz) : null;
  }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(s);
  if (!m || !date) return null;
  let h = +m[1];
  const ap = m[4] ? m[4][0].toLowerCase() : null;
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return zonedToUtc(date.y, date.mo, date.d, h, +m[2], +(m[3] || 0), tz);
}

function normTefillah(v) {
  const s = squash(v);
  if (s.startsWith('shach') || s.startsWith('shac') || s === 'morning') return 'Shacharis';
  if (s.startsWith('minch') || s === 'afternoon') return 'Mincha';
  if (s.startsWith('maar') || s.startsWith('arv') || s === 'evening') return 'Maariv';
  return null;
}

const numOrNull = (v) => {
  const n = Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

export function parseOldCsv(text, { tz = 'America/New_York' } = {}) {
  const rows = splitCsv(text);
  if (rows.length < 2) return [];
  const head = rows[0].map(squash);
  const col = {};
  for (const [k, names] of Object.entries(ALIASES)) {
    const i = head.findIndex((h) => names.includes(h));
    if (i >= 0) col[k] = i;
  }
  if (col.date === undefined && col.start === undefined) {
    throw new Error('it has no date or start time column (expected something like date_et or start_time)');
  }
  const used = new Set(Object.values(col));
  const out = [];
  for (const r of rows.slice(1)) {
    const get = (k) => (col[k] === undefined ? '' : (r[col[k]] ?? '').trim());
    let date = parseDate(get('date'));
    let startMs = parseTime(get('start'), date, tz);
    if (!date && startMs !== null) {
      const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(startMs));
      date = parseDate(f);
    }
    if (!date) continue;
    let endMs = parseTime(get('end'), date, tz);
    if (startMs !== null && endMs !== null && endMs < startMs) endMs += 24 * 3600 * 1000; // past midnight
    let minutes = numOrNull(get('minutes'));
    if (minutes === null && startMs !== null && endMs !== null) minutes = Math.round((endMs - startMs) / 60000);
    if (endMs === null && startMs !== null && minutes !== null) endMs = startMs + minutes * 60000;
    const ratingN = numOrNull(get('rating'));
    const legacy = {};
    head.forEach((h, i) => {
      if (!used.has(i) && (r[i] ?? '').trim() !== '') legacy[rows[0][i].trim()] = r[i].trim();
    });
    out.push({
      date: `${date.y}-${String(date.mo).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`,
      tefillah: normTefillah(get('tefillah')),
      startMs,
      endMs,
      minutes,
      rating: ratingN !== null && Number.isInteger(ratingN) && ratingN >= 1 && ratingN <= 5 ? ratingN : null,
      legacy,
    });
  }
  return out;
}
