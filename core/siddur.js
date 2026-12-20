// The weekday siddur as a list of sections per tefillah, with sizes.
// Sizes come from core/siddur-data.js (measured from Sefaria's Weekday Siddur Chabad).
// "lines" is a ROUGH estimate of lines in a Tehillas Hashem (letters / LETTERS_PER_LINE);
// position.js mostly uses proportions, and learns your real timing from confirmed marks.
import { SIDDUR } from './siddur-data.js';

export const LETTERS_PER_LINE = 45;
export const TEFILLOS = ['Shacharis', 'Mincha', 'Maariv'];

export const START_POINTS = {
  Shacharis: ['brachos', 'korbanos', 'hodu', 'pesukei', 'birchos_shema'],
  Mincha: ['korbanos', 'ashrei', 'amidah'],
  Maariv: ['vehu_rachum', 'shema'],
};
export const DEFAULT_START = { Shacharis: 'hodu', Mincha: 'ashrei', Maariv: 'vehu_rachum' };

function weekday(dateMs, tz) {
  if (dateMs == null) return null;
  const d = new Date(dateMs);
  if (!tz) return d.getDay();
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz }).format(d);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

/** Paragraph indexes (0-based) -> Sefaria ref with 1-based ranges, e.g. "... Shema 10-14". */
export function sefariaRef(sec) {
  if (!sec.paras || !sec.paras.length) return sec.ref;
  const runs = [];
  let a = sec.paras[0], b = a;
  for (const p of sec.paras.slice(1)) { if (p === b + 1) b = p; else { runs.push([a, b]); a = b = p; } }
  runs.push([a, b]);
  return runs.map(([x, y]) => `${sec.ref} ${x + 1}${y > x ? '-' + (y + 1) : ''}`);
}

/**
 * Sections of a tefillah from a start point onward, sized for that weekday.
 * returns [{key, name, he, letters, lines, anchor, still, refs:[...]}]
 */
export function sectionsFor(tefillah, { startPoint, dateMs, tz } = {}) {
  const all = SIDDUR[tefillah] || [];
  const start = startPoint || DEFAULT_START[tefillah];
  let i0 = all.findIndex((s) => s.key === start);
  if (i0 < 0) i0 = 0;
  const wd = weekday(dateMs, tz);
  const monThu = wd === 1 || wd === 4;
  const out = [];
  for (const s of all.slice(i0)) {
    if (s.monThuOnly && !monThu) continue;
    let letters = s.letters;
    if (s.monThuLetters && monThu) letters += s.monThuLetters;
    if (s.dayLetters && wd != null && wd >= 0 && wd <= 5) letters += s.dayLetters[wd];
    out.push({
      key: s.key, name: s.name, he: s.he, letters,
      lines: Math.max(1, Math.round(letters / LETTERS_PER_LINE)),
      anchor: s.anchor || null, still: !!s.still, refs: [].concat(sefariaRef(s)),
    });
  }
  return out;
}

export function sectionByKey(tefillah, key) {
  return (SIDDUR[tefillah] || []).find((s) => s.key === key) || null;
}

export function allSections(tefillah) {
  return (SIDDUR[tefillah] || []).map((s) => ({ key: s.key, name: s.name, he: s.he, refs: [].concat(sefariaRef(s)) }));
}
