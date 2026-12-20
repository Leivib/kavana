// Stand-ins used ONLY when a core/*.js function is not available (for example before
// tools/build.mjs has copied core/ next to the web app). They are deliberately modest:
// they never make up a score or a coach message. Anything they cannot know is null,
// and the screens hide nulls.

const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

export function sessionMetrics(session, detected) {
  if (session?.metrics) return session.metrics;
  const d = detected || session?.detected || null;
  const s = session?.startMs, e = session?.endMs;
  const minutes = num(s) && num(e) && e > s ? (e - s) / 60000 : num(session?.minutes);
  const lines = Array.isArray(d?.lineReturns) ? d.lineReturns.length : null;
  return {
    minutes,
    drifts: Array.isArray(d?.drifts) && d.window ? d.drifts.length : null,
    lpm: minutes && num(lines) ? lines / minutes : null,
    marks: Array.isArray(d?.marks) ? d.marks.length : null,
    focusPct: num(session?.focusPct),
  };
}

const KEYS = ['focusPct', 'minutes', 'drifts', 'lpm', 'marks'];
/** Same idea as core/score.js: compare with the last 30 days of the same tefillah, needs 3+. */
export function compareToBaseline(session, history) {
  const from = (session.startMs ?? Date.now()) - 30 * 864e5;
  const pool = (history || []).filter((h) => h.id !== session.id && h.tefillah === session.tefillah && !h.excluded && h.startMs >= from && h.metrics);
  const out = { n: pool.length };
  for (const k of KEYS) {
    const v = num(session.metrics?.[k]);
    const vals = pool.map((h) => num(h.metrics[k])).filter((x) => x !== null);
    if (v === null || vals.length < 3) { out[k] = null; continue; }
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    out[k] = { avg, delta: v - avg };
  }
  return out;
}

/** Without core/score.js we only show a coach message the server already wrote. */
export function coach(session) {
  const c = session?.coach;
  if (!c) return null;
  return typeof c === 'string' ? { title: null, text: c } : c;
}

const FACTORS = [
  { key: 'minyan', label: 'Davened with a minyan' },
  { key: 'bedBefore11', label: 'In bed before 11' },
  { key: 'phoneBefore', label: 'Phone before davening' },
];
/** checkins: {sessionId: {minyan, bedBefore11, phoneBefore}} */
export function factors(checkins, sessions) {
  return FACTORS.map((f) => {
    const yes = [], no = [];
    for (const s of sessions || []) {
      const c = checkins[s.id];
      const pct = num(s?.metrics?.focusPct);
      if (!c || pct === null || c[f.key] == null) continue;
      (c[f.key] ? yes : no).push(pct);
    }
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    return {
      key: f.key, label: f.label, yes: yes.length, no: no.length,
      delta: yes.length && no.length ? avg(yes) - avg(no) : null,
    };
  });
}

// A small section list so the app still works without core/siddur.js. Sefaria refs use
// the Siddur Sefard text, which is the closest weekday nusach Sefaria has under that name.
const R = 'Siddur Sefard, Weekday ';
export const SECTIONS = {
  shacharis: [
    { key: 'hodu', name: 'Hodu', he: 'הודו', sefariaRef: R + 'Shacharit, Hodu' },
    { key: 'yishtabach', name: 'Yishtabach', he: 'ישתבח', sefariaRef: R + 'Shacharit, Yishtabach' },
    { key: 'shema', name: 'Shema', he: 'שמע', sefariaRef: R + 'Shacharit, The Shema' },
    { key: 'amidah', name: 'Shemoneh Esrei', he: 'שמונה עשרה', sefariaRef: R + 'Shacharit, Amidah' },
    { key: 'tachanun', name: 'Tachanun', he: 'תחנון', sefariaRef: R + 'Shacharit, Tachanun' },
    { key: 'ashrei', name: 'Ashrei', he: 'אשרי', sefariaRef: R + 'Shacharit, Ashrei' },
    { key: 'aleinu', name: 'Aleinu', he: 'עלינו', sefariaRef: R + 'Shacharit, Aleinu' },
  ],
  mincha: [
    { key: 'ashrei', name: 'Ashrei', he: 'אשרי', sefariaRef: R + 'Shacharit, Ashrei' },
    { key: 'amidah', name: 'Shemoneh Esrei', he: 'שמונה עשרה', sefariaRef: R + 'Mincha, Amidah' },
    { key: 'tachanun', name: 'Tachanun', he: 'תחנון', sefariaRef: R + 'Mincha, Tachanun' },
    { key: 'aleinu', name: 'Aleinu', he: 'עלינו', sefariaRef: R + 'Shacharit, Aleinu' },
  ],
  maariv: [
    { key: 'vehu_rachum', name: 'Vehu Rachum', he: 'והוא רחום', sefariaRef: R + 'Maariv, The Shema' },
    { key: 'shema', name: 'Shema', he: 'שמע', sefariaRef: R + 'Maariv, The Shema' },
    { key: 'amidah', name: 'Shemoneh Esrei', he: 'שמונה עשרה', sefariaRef: R + 'Maariv, Amidah' },
    { key: 'aleinu', name: 'Aleinu', he: 'עלינו', sefariaRef: R + 'Shacharit, Aleinu' },
  ],
};
export const DEFAULT_START = { shacharis: 'hodu', mincha: 'ashrei', maariv: 'vehu_rachum' };
