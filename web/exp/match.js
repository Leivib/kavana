// Experiments only: finds where in the siddur a few heard (or read) Hebrew words are.
// Pure functions, no DOM, so they run in tests (test/exp-match.test.mjs) and in the page.
// Nothing here is used by the pen app.

const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

/** Hebrew text -> plain letters: no vowels or cantillation, final letters made regular,
 *  maqaf and punctuation become spaces, anything not a Hebrew letter is dropped. */
export function normalize(s) {
  return String(s ?? '')
    .replace(/[־׀׃׆]/g, ' ') // maqaf, paseq, sof pasuq, nun hafukha
    .replace(/[֑-ׇ]/g, '') // vowels and cantillation
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .replace(/[^א-ת]+/g, ' ')
    .trim();
}

export function words(s) {
  const n = normalize(s);
  return n ? n.split(' ') : [];
}

// Ways Hashem's name is written in the siddur or comes back from speech recognition.
const NAME = new Set(['יי', 'יהוה', 'ה', 'אדני', 'אדוני', 'השמ', 'אדושמ']);

/** Edit distance, giving up early (returns max+1) once it is clearly above max. */
export function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** How alike two normalized words are: 1 same, 0.75 one letter off (4+ letters),
 *  0.5 one starts the other (3+ letters), else 0. */
export function wordSim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (NAME.has(a) && NAME.has(b)) return 1;
  const short = a.length <= b.length ? a : b, long = short === a ? b : a;
  if (short.length >= 4 && editDistance(a, b, 1) <= 1) return 0.75;
  if (short.length >= 3 && long.startsWith(short)) return 0.5;
  return 0;
}

/**
 * Builds the searchable text.
 * sections: [{key, name, he, segments:[Hebrew strings]}]
 * Each section is cut into lines of about `lettersPerLine` letters (letters without
 * vowels), roughly a printed line; every paragraph starts a new line.
 * -> {words:[{w, d}], disp:[{text, s, l}], sections:[{key,name,he, lines:[{d0,d1,w0,w1}]}]}
 *    w = normalized word, d = index of the printed word it came from.
 */
export function buildIndex(sections, lettersPerLine = 45) {
  const idx = { words: [], disp: [], sections: [] };
  sections.forEach((sec, s) => {
    const lines = [];
    let line = null, letters = 0;
    const newLine = () => {
      line = { d0: idx.disp.length, d1: idx.disp.length, w0: idx.words.length, w1: idx.words.length };
      lines.push(line);
      letters = 0;
    };
    for (const seg of sec.segments || []) {
      if (!line || line.d1 > line.d0) newLine();
      for (const tok of String(seg).split(/\s+/).filter(Boolean)) {
        const ws = words(tok);
        const n = ws.join('').length;
        if (!ws.length) {
          // punctuation or a note mark: keep it with the word before
          if (line.d1 > line.d0) idx.disp[line.d1 - 1].text += ' ' + tok;
          continue;
        }
        if (letters > 0 && letters + n > lettersPerLine) newLine();
        const d = idx.disp.length;
        idx.disp.push({ text: tok, s, l: lines.length - 1 });
        for (const w of ws) idx.words.push({ w, d });
        letters += n;
        line.d1 = idx.disp.length;
        line.w1 = idx.words.length;
      }
    }
    if (lines.length && lines[lines.length - 1].d1 === lines[lines.length - 1].d0) lines.pop();
    idx.sections.push({ key: sec.key, name: sec.name, he: sec.he, lines });
  });
  return idx;
}

// Starter values (guesses, not tuned on real recordings yet).
export const MATCH = {
  maxHeard: 8, // only the last ~8 heard words are used
  reward: 2, // per matching word, times how alike (1 / 0.75 / 0.5)
  miss: -1, // heard word against a different text word
  gap: -0.7, // a word skipped on either side
  minScore: 5, // about 3 good words in a row before we show a place
  aheadWords: 160, // "just ahead" = up to this many words after the last place
  behindWords: 12,
  localSlack: 2, // a nearby place wins unless a far one scores this much more
};

/**
 * Where are the heard words? Local alignment (forgives dropped and extra words) of the
 * last few heard words against the whole text.
 * heard: array of raw or normalized words. opts.last: word index of the last place shown.
 * -> null, or {w (word index of the last matched word), s, l, score, local, matched:[word idx], disp:[printed word idx]}
 */
export function findPosition(index, heard, opts = {}) {
  const P = { ...MATCH, ...(opts.params || {}) };
  const h = heard.flatMap((x) => words(x)).slice(-P.maxHeard);
  const T = index.words;
  const n = h.length, m = T.length;
  if (n < 2 || !m) return null;
  // H[i][j]: best alignment ending at heard word i and text word j.
  const H = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const sims = [];
  for (let i = 1; i <= n; i++) {
    const hi = h[i - 1];
    const row = H[i], up = H[i - 1];
    const sr = new Float32Array(m + 1);
    for (let j = 1; j <= m; j++) {
      const sim = wordSim(hi, T[j - 1].w);
      sr[j] = sim;
      const diag = up[j - 1] + (sim > 0 ? P.reward * sim : P.miss);
      let v = diag;
      const a = up[j] + P.gap, b = row[j - 1] + P.gap;
      if (a > v) v = a;
      if (b > v) v = b;
      row[j] = v > 0 ? v : 0;
    }
    sims.push(sr);
  }
  // Score for "the text is at word j right now": best over heard end i, with a small
  // penalty for newest heard words left unmatched (they should be the freshest).
  const col = new Float32Array(m + 1);
  const colI = new Int16Array(m + 1);
  for (let j = 1; j <= m; j++) {
    let best = 0, bi = 0;
    for (let i = 1; i <= n; i++) {
      const v = H[i][j] + P.gap * (n - i) * 0.5;
      if (v > best) { best = v; bi = i; }
    }
    col[j] = best; colI[j] = bi;
  }
  let gj = 0;
  for (let j = 1; j <= m; j++) if (col[j] > col[gj]) gj = j;
  let pick = gj, local = false;
  if (Number.isInteger(opts.last) && opts.last >= 0) {
    const a = Math.max(1, opts.last + 1 - P.behindWords), b = Math.min(m, opts.last + 1 + P.aheadWords);
    let lj = 0;
    for (let j = a; j <= b; j++) if (col[j] > col[lj]) lj = j;
    if (lj && col[lj] >= P.minScore && col[lj] + P.localSlack >= col[gj]) { pick = lj; local = true; }
    else {
      // Far jump. Repeated text (Kaddish, Ashrei) scores the same in several places:
      // take the first near-best place AFTER the last one, not the earliest copy.
      for (let j = opts.last + 2; j <= m; j++) {
        if (col[j] >= P.minScore && col[j] + P.localSlack >= col[gj]) {
          while (j < m && col[j + 1] >= col[j]) j++; // climb to the end of that match
          pick = j;
          break;
        }
      }
    }
  }
  if (!pick || col[pick] < P.minScore) return null;
  // trace back the matched words
  const matched = [];
  let i = colI[pick], j = pick;
  while (i > 0 && j > 0 && H[i][j] > 0) {
    const sim = sims[i - 1][j];
    const diag = H[i - 1][j - 1] + (sim > 0 ? P.reward * sim : P.miss);
    if (Math.abs(H[i][j] - diag) < 1e-4) { if (sim > 0) matched.push(j - 1); i--; j--; }
    else if (Math.abs(H[i][j] - (H[i - 1][j] + P.gap)) < 1e-4) i--;
    else j--;
  }
  matched.reverse();
  const w = matched.length ? matched[matched.length - 1] : pick - 1;
  const d = T[w].d;
  const disp = [...new Set(matched.map((k) => T[k].d))];
  return { w, s: index.disp[d].s, l: index.disp[d].l, score: col[pick], local, matched, disp };
}

/** The printed words of line l in section s. */
export function lineText(index, s, l) {
  const ln = index.sections[s]?.lines[l];
  if (!ln) return [];
  const out = [];
  for (let d = ln.d0; d < ln.d1; d++) out.push({ d, text: index.disp[d].text });
  return out;
}

/** Camera: the siddur word closest to what OCR read. -> {w, d, text, s, l, sim} or null.
 *  near (word index) breaks ties toward a place we already believe. */
export function snapWord(index, raw, opts = {}) {
  const q = words(raw).sort((a, b) => b.length - a.length)[0];
  if (!q || q.length < 2) return null;
  const maxD = q.length >= 6 ? 2 : 1;
  let best = null;
  index.words.forEach((t, w) => {
    let score;
    if (t.w === q) score = 3;
    else {
      const e = editDistance(q, t.w, maxD);
      if (e > maxD) return;
      score = 2 - e * 0.6;
    }
    if (Number.isInteger(opts.near)) score -= Math.min(1, Math.abs(w - opts.near) / 2000) * 0.5;
    if (!best || score > best.score) best = { w, score };
  });
  if (!best) return null;
  const d = index.words[best.w].d;
  return { w: best.w, d, text: index.disp[d].text, s: index.disp[d].s, l: index.disp[d].l, sim: best.score };
}

/** Do the camera word and the audio place agree? Same section, within `lines` lines. */
export function agrees(a, b, lines = 1) {
  if (!a || !b) return false;
  return a.s === b.s && Math.abs(a.l - b.l) <= lines;
}

/** "Right 7 of 9 times (78%)" numbers from taps. */
export function tally(taps) {
  const n = taps.length, right = taps.filter((t) => t.right).length;
  return { right, n, pct: n ? Math.round((right / n) * 100) : null };
}
