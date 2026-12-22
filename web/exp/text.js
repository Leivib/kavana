// Experiments only: loads a whole tefillah's text from Sefaria (in order) and builds the
// searchable index. Kept in sessionStorage so reopening the test is instant.
import { SIDDUR } from '../core/siddur-data.js';
import { sefariaRef } from '../core/siddur.js';
import { sectionText } from '../sefaria.js';
import { buildIndex } from './match.js';

const LETTERS_PER_LINE = 45;
const mem = new Map();

function sectionsOf(tefillah) {
  const wd = new Date().getDay();
  const monThu = wd === 1 || wd === 4;
  // Torah reading only on Monday and Thursday, like the main app
  return (SIDDUR[tefillah] || []).filter((s) => !s.monThuOnly || monThu)
    .map((s) => ({ key: s.key, name: s.name, he: s.he, refs: [].concat(sefariaRef(s)) }));
}

/** -> index from match.js buildIndex. onProgress(done, total). Throws a plain-English Error. */
export async function loadTefillah(tefillah, onProgress) {
  const secs = sectionsOf(tefillah);
  const ck = `kv_exp_text_${tefillah}_${secs.map((s) => s.key).join('.')}`;
  if (mem.has(ck)) return mem.get(ck);
  let data = null;
  try { data = JSON.parse(sessionStorage.getItem(ck) || 'null'); } catch { data = null; }
  if (!data) {
    if (navigator.onLine === false) throw new Error("You're offline. The siddur text comes from the internet (Sefaria) the first time.");
    const total = secs.reduce((n, s) => n + s.refs.length, 0);
    let done = 0;
    onProgress?.(0, total);
    data = await Promise.all(secs.map(async (s) => {
      const parts = [];
      for (const ref of s.refs) {
        parts.push(await sectionText(ref));
        onProgress?.(++done, total);
      }
      return { key: s.key, name: s.name, he: s.he, segments: parts.flatMap((p) => p.segments) };
    }));
    try { sessionStorage.setItem(ck, JSON.stringify(data)); } catch { /* too big: fine, keep in memory */ }
  }
  const index = buildIndex(data, LETTERS_PER_LINE);
  mem.set(ck, index);
  return index;
}
