// Live siddur text and word meanings from Sefaria (CORS is open on both endpoints).
const TEXT_URL = (ref) => `https://www.sefaria.org/api/v3/texts/${encodeURIComponent(ref)}?version=hebrew`;
const WORD_URL = (w) => `https://www.sefaria.org/api/words/${encodeURIComponent(w)}`;
export const DEFAULT_ATTRIBUTION = 'Text: Weekday Siddur Chabad (Wikisource) via Sefaria';

const textCache = new Map();

function decodeEntities(s) {
  const t = document.createElement('textarea');
  t.innerHTML = s;
  return t.value;
}
export function stripHtml(s) {
  return decodeEntities(String(s)
    .replace(/<sup[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<i class="footnote"[^>]*>[\s\S]*?<\/i>/gi, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}
function flatten(x, out = []) {
  if (Array.isArray(x)) x.forEach((y) => flatten(y, out));
  else if (typeof x === 'string') out.push(x);
  return out;
}

/** -> {segments:[plain Hebrew strings], attribution} */
export async function sectionText(ref) {
  if (textCache.has(ref)) return textCache.get(ref);
  let res;
  try {
    res = await fetch(TEXT_URL(ref));
  } catch {
    throw new Error("Can't reach Sefaria. Are you online?");
  }
  if (!res.ok) throw new Error(`Sefaria could not find this part (${res.status}).`);
  const j = await res.json();
  const v = (j.versions || [])[0];
  if (!v) throw new Error('Sefaria has no Hebrew text for this part.');
  const segments = flatten(v.text).map(stripHtml).filter((s) => s.length > 0);
  const book = String(j.indexTitle || ref.split(',')[0]).trim();
  const out = { segments, attribution: v.versionTitle ? `Text: ${book} (${v.versionTitle}) via Sefaria` : DEFAULT_ATTRIBUTION };
  textCache.set(ref, out);
  return out;
}

/** Cuts segments into small chunks of at most ~maxWords words. */
export function chunkSegments(segments, maxWords = 22) {
  const chunks = [];
  for (const seg of segments) {
    const words = seg.split(' ');
    if (words.length <= maxWords + 6) { chunks.push(seg); continue; }
    const parts = Math.ceil(words.length / maxWords);
    const per = Math.ceil(words.length / parts);
    for (let i = 0; i < words.length; i += per) chunks.push(words.slice(i, i + per).join(' '));
  }
  return chunks;
}

/** Hebrew word without vowels/cantillation/punctuation. */
export function plainHebrew(w) {
  return String(w)
    .replace(/[֑-ׇ]/g, (c) => (c === '־' ? ' ' : ''))
    .replace(/[^א-ת ]/g, '')
    .trim()
    .split(' ')[0] || '';
}

function firstDefinition(entry) {
  const stack = [...(entry?.content?.senses || [])];
  while (stack.length) {
    const s = stack.shift();
    if (s?.definition) {
      const d = stripHtml(s.definition).replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ');
      if (d) return d;
    }
    if (s?.senses) stack.unshift(...s.senses);
  }
  return null;
}

/** Looks a word up in Sefaria's lexicons. -> {definition|null, headword|null} */
export async function lookupWord(word) {
  const plain = plainHebrew(word);
  if (!plain) return { definition: null, headword: null };
  const tries = [plain];
  if (plain.length > 3 && 'והבלמשכ'.includes(plain[0])) tries.push(plain.slice(1));
  if (plain.length > 4 && 'והבלמשכ'.includes(plain[0]) && 'הבלמכ'.includes(plain[1])) tries.push(plain.slice(2));
  for (const w of tries) {
    let list;
    try {
      const res = await fetch(WORD_URL(w));
      if (!res.ok) continue;
      list = await res.json();
    } catch {
      throw new Error("Can't reach Sefaria. Type the meaning yourself.");
    }
    for (const e of Array.isArray(list) ? list : []) {
      const d = firstDefinition(e);
      if (d) return { definition: shorten(d), headword: e.headword || w };
    }
  }
  return { definition: null, headword: null };
}

function shorten(d) {
  let s = d.split(/;|,|\(|\[/)[0].trim().replace(/[,.:]+$/, '');
  if (s.length < 3) s = d.split(/;|\(|\[/)[0].trim().replace(/[,.:]+$/, '');
  if (s.length > 60) s = s.slice(0, 57).replace(/\s+\S*$/, '') + '…';
  return s || d.slice(0, 60);
}
