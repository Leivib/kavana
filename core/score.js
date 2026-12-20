// Numbers and words shown in the app. Rule: only from real data, and a number that
// is not valid yet is null (the app hides it). Nothing here is ever made up.

const MIN_SEC_FOR_SCORE = 120;

/**
 * Kavana % (plain words): the share of your davening time when the pen shows you were
 * moving through the siddur or standing still where you should be (Shemoneh Esrei),
 * rather than stopped somewhere else (a "drift").
 */
export function sessionMetrics(det) {
  const total = Math.max(0, det.window.end - det.window.start);
  const driftSec = det.drifts.reduce((a, d) => a + (d.t1 - d.t0), 0);
  const expectedSec = det.expectedStills.reduce((a, d) => a + (d.t1 - d.t0), 0);
  const readingMin = Math.max(0, total - expectedSec - driftSec) / 60;
  const valid = total >= MIN_SEC_FOR_SCORE;
  return {
    minutes: Math.round(total / 60),
    seconds: total,
    drifts: valid ? det.drifts.length : null,
    driftMinutes: valid ? Math.round(driftSec / 6) / 10 : null,
    focusPct: valid ? Math.round(100 * (total - driftSec) / total) : null,
    // lines a minute only counts while reading (not Shemoneh Esrei, not drifts)
    lpm: valid && det.gyro && readingMin >= 1 ? Math.round(10 * det.lineReturns.length / readingMin) / 10 : null,
    lines: det.gyro ? det.lineReturns.length : null,
    marks: det.marks.length,
  };
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/**
 * Compare a session with the last 30 days of the same tefillah.
 * history: [{startMs, tefillah, metrics, excluded}] (other sessions)
 * returns {focusPct:{delta, dir, better}|null, ...} - null when fewer than 3 sessions to compare.
 */
export function compareToBaseline(session, history, { days = 30, minN = 3 } = {}) {
  const from = session.startMs - days * 86400e3;
  const pool = history.filter((h) => h.id !== session.id && !h.excluded && !h.deleted &&
    h.tefillah === session.tefillah && h.startMs >= from && h.startMs < session.startMs && h.metrics);
  const out = { n: pool.length };
  const lowerIsBetter = { drifts: true };
  for (const k of ['focusPct', 'minutes', 'drifts', 'lpm', 'marks']) {
    const v = session.metrics?.[k];
    const vals = pool.map((h) => h.metrics[k]).filter((x) => x != null);
    if (v == null || vals.length < minN) { out[k] = null; continue; }
    const avg = mean(vals);
    const delta = Math.round((v - avg) * 10) / 10;
    out[k] = {
      avg: Math.round(avg * 10) / 10, delta,
      dir: delta > 0 ? 'up' : delta < 0 ? 'down' : 'same',
      better: delta === 0 ? null : (lowerIsBetter[k] ? delta < 0 : delta > 0),
    };
  }
  return out;
}

/** Short coach text for a session. Facts only; returns null if there is nothing solid to say. */
export function coach(session, history) {
  const m = session.metrics;
  if (!m || m.focusPct == null) return null;
  const cmp = compareToBaseline(session, history);
  const parts = [];
  let title;
  if (cmp.focusPct) {
    const d = Math.round(cmp.focusPct.delta);
    title = d >= 5 ? `Strong ${session.tefillah}` : d <= -5 ? `A harder ${session.tefillah}` : `A steady ${session.tefillah}`;
    if (d !== 0) parts.push(`${Math.abs(d)} points ${d > 0 ? 'above' : 'below'} your ${session.tefillah} average.`);
  } else {
    title = `${session.tefillah} recorded`;
    const left = 3 - Math.min(3, cmp.n);
    parts.push(`After ${left} more ${session.tefillah} ${left === 1 ? 'recording' : 'recordings'} you'll see how this compares.`);
  }
  const placed = (session.drifts || []).filter((d) => d.position && d.position.confidence >= 0.5);
  if (m.drifts === 0) parts.push('No drifts.');
  else if (placed.length && placed.length === m.drifts) {
    const names = [...new Set(placed.map((d) => d.position.sectionName))];
    parts.push(`${m.drifts === 1 ? 'Your drift' : `All ${m.drifts} drifts`} came in ${names.join(' and ')}.`);
  } else if (m.drifts) parts.push(`${m.drifts} ${m.drifts === 1 ? 'drift' : 'drifts'}.`);
  return { title, text: parts.join(' ') };
}

/**
 * "What affects your kavana": average Kavana % with yes vs no for each question.
 * checkins: {sessionId: {minyan, bedBefore11, phoneBefore}} ; sessions: [{id, metrics}]
 * Only rows with at least minN yes AND minN no answers are returned.
 */
export const QUESTIONS = [
  { key: 'minyan', label: 'Davened with a minyan' },
  { key: 'bedBefore11', label: 'In bed before 11' },
  { key: 'phoneBefore', label: 'Phone before davening' },
];
export function factors(checkins, sessions, { minN = 3 } = {}) {
  const rows = [];
  for (const q of QUESTIONS) {
    const yes = [], no = [];
    for (const s of sessions) {
      const c = checkins[s.id];
      const v = s.metrics?.focusPct;
      if (!c || v == null || c[q.key] == null || s.excluded || s.deleted) continue;
      (c[q.key] ? yes : no).push(v);
    }
    if (yes.length < minN || no.length < minN) continue;
    const diff = Math.round(mean(yes) - mean(no));
    rows.push({ key: q.key, label: q.label, diff, yesN: yes.length, noN: no.length });
  }
  return rows.sort((a, b) => b.diff - a.diff);
}

/** Weekly summary for the Words/coach screen, built only from real data. */
export function weeklySummary(sessions, words, { weekStartMs, weekEndMs }) {
  const wk = sessions.filter((s) => !s.excluded && !s.deleted && s.startMs >= weekStartMs && s.startMs < weekEndMs);
  const scored = wk.filter((s) => s.metrics?.focusPct != null);
  const newWords = words.filter((w) => w.created_ms >= weekStartMs && w.created_ms < weekEndMs);
  if (!wk.length) return null;
  const byTef = {};
  for (const s of scored) (byTef[s.tefillah] = byTef[s.tefillah] || []).push(s.metrics.focusPct);
  const lines = [`You recorded ${wk.length} ${wk.length === 1 ? 'tefillah' : 'tefillos'} this week.`];
  const avgs = Object.entries(byTef).filter(([, v]) => v.length >= 2).map(([t, v]) => [t, Math.round(mean(v))]);
  if (avgs.length >= 2) {
    avgs.sort((a, b) => b[1] - a[1]);
    lines.push(`Your best was ${avgs[0][0]} (${avgs[0][1]}% on average); ${avgs[avgs.length - 1][0]} was lowest (${avgs[avgs.length - 1][1]}%).`);
  }
  if (newWords.length) lines.push(`You saved ${newWords.length} new ${newWords.length === 1 ? 'word' : 'words'}.`);
  return { text: lines.join(' '), sessions: wk.length, newWords: newWords.length };
}

/** Focus word of the week: the saved word you get wrong most in the quiz, else the newest. */
export function focusWord(words) {
  if (!words.length) return null;
  const scored = words.map((w) => ({ w, s: (w.quiz_wrong || 0) - (w.quiz_right || 0) * 0.5 }));
  scored.sort((a, b) => b.s - a.s || (b.w.created_ms || 0) - (a.w.created_ms || 0));
  return scored[0].w;
}
