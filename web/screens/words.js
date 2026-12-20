import { store, counted, metricsOf, deleteWord, quizStats, sessionsOn, withMetrics } from '../store.js';
import * as core from '../core.js';
import { sectionInfo } from './marks.js';
import { esc, ok, TNAME, TEFILLOS, navBar, dayKey, weekStart, keyToDate, addDays, confirmSheet, toast, icon } from '../ui.js';
import { plainHebrew } from '../sefaria.js';

/** Most-marked / least-known word, preferring words saved this week. */
export function focusWord(words, stats, weekStartMs) {
  if (!words.length) return null;
  const score = (w) => {
    const st = stats[w.id] || {};
    return (w.count || 1) + 2 * (st.wrong || 0) - (st.right || 0);
  };
  const recent = words.filter((w) => (w.createdMs || 0) >= weekStartMs);
  const pool = recent.length ? recent : words;
  return pool.slice().sort((a, b) => score(b) - score(a) || (b.createdMs || 0) - (a.createdMs || 0))[0];
}

/** A short summary of this week, built only from recorded data. Returns sentences. */
export function weekSummary(wkKey) {
  const ss = [];
  for (let i = 0; i < 7; i++) ss.push(...sessionsOn(addDays(wkKey, i)).filter((s) => !s.excluded && s.tefillah));
  if (!ss.length) return ['No davenings recorded yet this week.'];
  const out = [];
  const pcts = ss.map((s) => metricsOf(s).focusPct).filter(ok);
  out.push(`You recorded ${ss.length} davening${ss.length === 1 ? '' : 's'} this week${pcts.length ? `, with an average kavana of ${Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length)}%` : ''}.`);
  const byTef = TEFILLOS.map((t) => {
    const v = ss.filter((s) => s.tefillah === t).map((s) => metricsOf(s).focusPct).filter(ok);
    return { t, n: v.length, avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null };
  }).filter((x) => x.n >= 2);
  if (byTef.length >= 2) {
    byTef.sort((a, b) => b.avg - a.avg);
    out.push(`${TNAME[byTef[0].t]} was your strongest (${Math.round(byTef[0].avg)}%), ${TNAME[byTef[byTef.length - 1].t]} the hardest (${Math.round(byTef[byTef.length - 1].avg)}%).`);
  }
  const drifts = ss.map((s) => metricsOf(s).drifts).filter(ok);
  if (drifts.length) {
    const total = drifts.reduce((a, b) => a + b, 0);
    out.push(`You drifted ${total} time${total === 1 ? '' : 's'} in total, about ${(total / drifts.length).toFixed(1)} per davening.`);
  }
  const ids = new Set(ss.map((s) => s.id));
  const marks = store.state.marks.filter((m) => ids.has(m.sessionId));
  if (marks.length) {
    const secCount = {};
    for (const m of marks) if (m.confirmed && m.section) secCount[m.section] = (secCount[m.section] || 0) + 1;
    const top = Object.entries(secCount).sort((a, b) => b[1] - a[1])[0];
    const s0 = top && ss.find((s) => sectionInfo(s.tefillah, top[0]));
    const name = top && s0 ? sectionInfo(s0.tefillah, top[0])?.name : null;
    out.push(`You marked ${marks.length} place${marks.length === 1 ? '' : 's'} to learn${name && top[1] > 1 ? `, most in ${name}` : ''}.`);
  }
  return out;
}

export function render() {
  const words = (store.state.words || []).slice().sort((a, b) => (b.createdMs || 0) - (a.createdMs || 0));
  const stats = quizStats();
  const wkKey = weekStart(dayKey(Date.now()));
  const wkMs = keyToDate(wkKey).getTime();
  const withStats = words.map((w) => ({ ...w, quizRight: (w.quizRight || 0) + (stats[w.id]?.right || 0), quizWrong: (w.quizWrong || 0) + (stats[w.id]?.wrong || 0) }));
  const fromCore = core.pickFocusWord(withStats);
  const fw = fromCore !== undefined ? (fromCore ? words.find((w) => w.id === fromCore.id) || fromCore : null) : focusWord(words, stats, wkMs);
  const wk = core.weekly(counted().map(withMetrics), words, { weekStartMs: wkMs, weekEndMs: wkMs + 7 * 864e5 });
  const summary = wk === undefined ? weekSummary(wkKey) : wk?.text ? [wk.text] : ['No davenings recorded yet this week.'];
  void counted;

  const html = `<div class="screen">
<div class="topbar"><div style="width:44px"></div><div class="cap" style="letter-spacing:.42em;font-size:13px;font-weight:700">WORDS</div><div style="width:44px"></div></div>
<div class="scroll">
${fw ? `<div class="card m16" style="margin-top:18px;padding:16px 18px">
<div class="cap muted">Focus word of the week</div>
<div class="spread" style="margin-top:8px;align-items:flex-end"><div style="font-size:17px;font-weight:800;min-width:0">${esc(fw.en || '')}</div><div class="he" style="font-size:38px;font-weight:700;line-height:1.1">${esc(fw.he)}</div></div>
<div class="hint">${fw.count > 1 ? `You marked it ${fw.count} times. ` : ''}Look for it next time you daven.</div>
</div>` : ''}
<div class="card m16" style="margin-top:12px;padding:16px 18px">
<div class="cap muted">This week</div>
${summary.map((t) => `<p style="font-size:15px;line-height:1.45;color:var(--body);margin:8px 0 0">${esc(t)}</p>`).join('')}
</div>
<div class="m16" style="margin-top:12px">${words.length >= 4
    ? '<a class="btn primary block" href="#/quiz">Quiz me</a>'
    : `<div class="card pad hint" style="margin-top:0">The quiz opens once you've saved 4 words (${words.length} so far). Double-tap words in your marked places to save them.</div>`}</div>
<div class="section-head"><h2>Saved words</h2><div class="cap muted">${words.length || ''}</div></div>
<div class="card m16" style="margin-top:12px;padding:4px 16px">
${words.length ? words.map((w) => {
    const st = stats[w.id] || {};
    const known = (st.right || 0) - (st.wrong || 0);
    return `<div class="listrow wordrow">
<div style="flex:1;min-width:0"><div style="font-weight:700;font-size:15px">${esc(w.en || '–')}</div>
<div class="rowsub">${esc([w.tefillah && TNAME[w.tefillah], w.section && w.tefillah && sectionInfo(w.tefillah, w.section)?.name, known >= 2 ? 'known' : null].filter(Boolean).join(' · '))}</div></div>
<div class="he">${esc(w.he)}</div>
<button class="iconbtn" data-del="${esc(w.id)}" aria-label="Remove ${esc(plainHebrew(w.he) || 'word')}">${icon.close()}</button>
</div>`;
  }).join('') : '<p class="empty-line">No saved words yet. After a sync, confirm a mark and double-tap a word.</p>'}
</div>
</div>
${navBar('words')}
</div>`;
  return {
    html,
    mount(root) {
      root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
        if (!(await confirmSheet('Remove this word?', 'It will be taken off your list.', 'Remove', true))) return;
        try { await deleteWord(b.dataset.del); toast('Removed.'); } catch (e) { toast(e.message, 5000); }
      }));
    },
  };
}
