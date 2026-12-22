import { store, counted, sessionsOn, metricsOf, historyBefore, marksFor, visible, withMetrics, patchSession } from '../store.js';
import * as core from '../core.js';
import { configured } from '../api.js';
import { penInfo } from '../pen.js';
import { runSync } from '../actions.js';
import { esc, ok, TEFILLOS, TNAME, ringSvg, icon, navBar, dayKey, addDays, dayLabel, timeRange, clock, ago, chipStyle, weekStart, keyToDate, toast, TEF_COLOR, tefChipStyle } from '../ui.js';

// Rough latest times; used only to decide whether a tefillah is still "up next" today.
const WINDOW_END_H = { shacharis: 12, mincha: 19.5, maariv: 24 };

/** Median start time (minutes after midnight) over the last 30 days; null with < 3 sessions. */
export function typicalStart(tef) {
  const since = Date.now() - 30 * 864e5;
  const mins = counted()
    .filter((s) => s.tefillah === tef && ok(s.startMs) && s.startMs >= since)
    .map((s) => { const d = new Date(s.startMs); return d.getHours() * 60 + d.getMinutes(); })
    .sort((a, b) => a - b);
  if (mins.length < 3) return null;
  return mins[Math.floor(mins.length / 2)];
}
const minsToClock = (m) => clock(new Date(2000, 0, 1, Math.floor(m / 60), m % 60).getTime(), false);

/** The session that represents a tefillah on a day: the longest one that counts. */
export function mainSession(list, tef) {
  const c = list.filter((s) => s.tefillah === tef);
  if (!c.length) return null;
  const countedOnes = c.filter((s) => !s.excluded);
  const pool = countedOnes.length ? countedOnes : c;
  return pool.reduce((a, b) => ((metricsOf(b).minutes || 0) > (metricsOf(a).minutes || 0) ? b : a));
}

/** True until the first sync brings in a davening: then only the welcome card shows. */
export function beforeFirstSync() {
  if (store.demo) return false;
  const p = penInfo();
  return !(store.state.sessions || []).length && !p.lastSync;
}

/** One clear card with one button: set up the pen, or (once set up) sync it. */
export function welcomeCard() {
  const p = penInfo();
  const ready = !!(p.fw || p.setupMs);
  return `<div class="card m16 welcome">
<h2>Welcome to Kavana</h2>
<p>${ready ? 'Your pen is ready. Daven with it, then sync here and your davening shows up.' : 'Kavana shows how you daven, day by day. Start by putting the Kavana software on your pen. Keep the phone next to it; it usually takes under a minute.'}</p>
${ready ? '<button class="btn primary block" data-act="sync">Sync your pen</button>' : '<a class="btn primary block" href="#/settings?setup=1">Set up your pen</a>'}
</div>`;
}

export function streak() {
  const days = new Set(counted().filter((s) => ok(s.startMs)).map((s) => dayKey(s.startMs)));
  let k = dayKey(Date.now());
  if (!days.has(k)) k = addDays(k, -1);
  let n = 0;
  while (days.has(k)) { n++; k = addDays(k, -1); }
  return n;
}

function ringCell(tef, s, upNext) {
  const m = s ? metricsOf(s) : null;
  const pct = s && !s.excluded ? m.focusPct : null;
  let inner;
  if (ok(pct)) {
    inner = `<div class="in" style="font-size:30px;font-weight:800;letter-spacing:-0.02em;flex-direction:row">${Math.round(pct)}<span style="font-size:14px;margin-top:8px">%</span></div>`;
  } else if (!s && upNext) {
    inner = `<div class="in"><span style="font-size:13px;font-weight:700;color:var(--muted)">Up next</span>${upNext.time ? `<span style="font-size:15px;font-weight:800;margin-top:2px">${esc(upNext.time)}</span>` : ''}</div>`;
  } else {
    inner = s && s.excluded ? `<div class="in"><span style="font-size:13px;font-weight:700;color:var(--muted)">Not scored</span></div>` : `<div class="in"><span style="font-size:13px;font-weight:700;color:var(--muted)">${s ? 'No score' : 'Not recorded'}</span></div>`;
  }
  const body = `<div class="ring" style="width:104px;height:104px">${ringSvg(104, s && !s.excluded ? pct : null, TEF_COLOR[tef])}${inner}</div>
<div class="lbl" style="margin-top:10px;${ok(pct) ? '' : 'color:var(--muted)'}">${TNAME[tef]}</div>`;
  const label = ok(pct) ? `${TNAME[tef]}: ${Math.round(pct)} percent` : s ? `${TNAME[tef]}: no score yet` : upNext ? `${TNAME[tef]}: up next` : `${TNAME[tef]}: nothing recorded`;
  return s
    ? `<a class="ringcell" href="#/session/${encodeURIComponent(s.id)}" aria-label="${esc(label)}">${body}</a>`
    : `<div class="ringcell" role="img" aria-label="${esc(label)}">${body}</div>`;
}

function suspectCard(s) {
  if (!s.suspect || !s.excluded || s.excludedByUser) return '';
  return `<div class="card m16 pad" style="margin-top:12px;border-color:var(--orange)"><div class="lbl" style="color:var(--orange)">${s.tefillah ? TNAME[s.tefillah] : 'A recording'} was not scored</div>
<p style="font-size:14px;line-height:1.45;color:var(--body);margin:6px 0 0">${esc(s.suspect)}</p>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px"><button class="btn small" data-include="${esc(s.id)}">It was davening, score it</button><a class="btn small" href="#/session/${encodeURIComponent(s.id)}">Look at it</a></div></div>`;
}

function sessionRow(s) {
  const m = metricsOf(s);
  const pct = !s.excluded ? m.focusPct : null;
  const name = s.tefillah ? TNAME[s.tefillah] : 'Pick the tefillah';
  const subParts = [];
  if (s.timeUnknown || !ok(s.startMs)) subParts.push('Time unknown');
  else subParts.push(timeRange(s.startMs, s.endMs));
  if (ok(m.minutes)) subParts.push(`${Math.round(m.minutes)} min`);
  if (s.excluded) subParts.push('Not counted');
  if (s.label) subParts.push('Labeled');
  return `<a class="dayrow" href="#/session/${encodeURIComponent(s.id)}">
<div class="chip" style="${tefChipStyle(s.tefillah, pct)}">${ok(pct) ? Math.round(pct) + '%' : s.excluded ? '<span style="font-size:11px">Not scored</span>' : '<span style="font-size:11px">Pick</span>'}</div>
<div style="flex:1;min-width:0"><div class="lbl">${esc(name)}</div><div class="rowsub">${esc(subParts.join(' · '))}</div></div>
${icon.right()}
</a>`;
}

export function render(params, q) {
  const todayKey = dayKey(Date.now());
  let k = q.d && /^\d{4}-\d{2}-\d{2}$/.test(q.d) ? q.d : todayKey;
  if (k > todayKey) k = todayKey;
  const isToday = k === todayKey;
  const list = sessionsOn(k);
  const byTef = Object.fromEntries(TEFILLOS.map((t) => [t, mainSession(list, t)]));

  // Up next (today only)
  let upNext = null;
  if (isToday) {
    const now = new Date();
    const h = now.getHours() + now.getMinutes() / 60;
    const lastIdx = Math.max(-1, ...TEFILLOS.map((t, i) => (byTef[t] ? i : -1)));
    const tef = TEFILLOS.find((t, i) => i > lastIdx && !byTef[t] && h < WINDOW_END_H[t]);
    if (tef) {
      const typ = typicalStart(tef);
      upNext = { tef, time: typ !== null ? minsToClock(typ) : '' };
    }
  }

  // Pen status
  const p = store.demo ? store.demoPen : penInfo();
  const dot = ok(p.bat) ? (p.bat >= 30 ? 'var(--green)' : p.bat >= 15 ? 'var(--orange)' : 'var(--danger)') : null;
  const penLabel = ok(p.lastSync) ? `${ago(p.lastSync)}${ok(p.bat) ? ` · ${p.bat}%` : ''}` : 'Sync';
  const penAria = `${ok(p.bat) ? `Pen battery ${p.bat} percent. ` : ''}${ok(p.lastSync) ? `Last synced ${penLabel}. ` : ''}Tap to sync the pen.`;

  // Coach
  const dayCounted = list.filter((s) => !s.excluded && s.tefillah);
  const latest = dayCounted[dayCounted.length - 1] || null;
  let coachMsg = null;
  if (latest) {
    coachMsg = core.coachFor(withMetrics(latest), historyBefore(latest).map(withMetrics));
  }
  const unconfirmed = list.flatMap((s) => marksFor(s.id)).filter((m) => !m.confirmed).length;

  // Words this week
  const wk = keyToDate(weekStart(todayKey)).getTime();
  const words = store.state.words || [];
  const wordsWeek = words.filter((w) => (w.createdMs || 0) >= wk).length;

  const st = streak();
  const setup = !store.demo && !configured();
  const firstDay = beforeFirstSync();
  const stepsHtml = firstDay ? welcomeCard() : '';

  const rows = list.map(sessionRow);
  if (upNext && !byTef[upNext.tef]) {
    rows.push(`<div class="dayrow">
<div class="chip dashed">${upNext.time ? esc(upNext.time) : 'Next'}</div>
<div style="flex:1;min-width:0"><div class="lbl" style="color:var(--muted)">${TNAME[upNext.tef]}</div><div class="rowsub">Just start pointing to record</div></div>
</div>`);
  }

  const html = `<div class="screen">
<div class="topbar">
  <a class="avatar" href="#/settings" aria-label="Settings"><span>${localStorage.getItem('kv_name') ? esc(localStorage.getItem('kv_name').trim()[0].toUpperCase()) : icon.cog()}</span></a>
  <div class="picker">
    <a class="arrow" href="#/today?d=${addDays(k, -1)}" aria-label="Previous day">${icon.left()}</a>
    <div class="lbl pill">${isToday ? 'Today' : k === addDays(todayKey, -1) ? 'Yesterday' : esc(dayLabel(k))}</div>
    ${isToday ? `<span class="arrow" aria-hidden="true">${icon.right('var(--faint)')}</span>` : `<a class="arrow" href="#/today?d=${addDays(k, 1)}" aria-label="Next day">${icon.right()}</a>`}
  </div>
  <button class="penstat" data-act="sync" aria-label="${esc(penAria)}">${icon.pen(dot)}${esc(penLabel)}</button>
</div>
<div class="scroll">

${store.error && !store.demo ? `<div class="hint" style="text-align:center;margin:6px 20px 0">Showing saved data. ${esc(store.error)}</div>` : ''}
${firstDay ? '' : `<div class="rings">${TEFILLOS.map((t) => ringCell(t, byTef[t], upNext?.tef === t ? upNext : null)).join('')}</div>`}
${setup ? `<div class="card m16 coach"><div style="flex:1"><h3>One step to finish</h3><p>Type your personal key in Settings once, so your davening is saved and shows up here.</p>
<a class="btn primary small" href="#/settings" style="margin-top:12px">Open Settings</a></div></div>` : ''}
${stepsHtml}
${!setup && coachMsg ? `<div class="card m16 coach">
<div style="flex:1;min-width:0">${coachMsg.title ? `<h3>${esc(coachMsg.title)}</h3>` : ''}<p${coachMsg.title ? '' : ' style="margin-top:0"'}>${esc(coachMsg.text)}</p></div>
${unconfirmed ? `<a class="checkbtn" href="#/marks?d=${k}" aria-label="${unconfirmed} marks to check">${icon.check()}<span>${unconfirmed}</span></a>` : ''}
</div>` : ''}
${!setup && !coachMsg && unconfirmed ? `<a class="card m16 coach" href="#/marks?d=${k}"><div style="flex:1"><h3>${unconfirmed} mark${unconfirmed > 1 ? 's' : ''} to check</h3><p>Tell the app where you were when you double-tapped.</p></div>${icon.right()}</a>` : ''}
${firstDay ? '' : `<div class="m16 grid2" style="margin-top:12px">
  <div class="card pad"><div class="cap muted">Streak</div>
  <div class="row" style="gap:8px;margin-top:8px">${st > 0 ? `<span class="bignum">${st}</span><span style="font-size:13px;font-weight:700;color:var(--green)">day${st > 1 ? 's' : ''} in a row</span>` : `<span class="bignum">0</span><span style="font-size:13px;font-weight:700;color:var(--muted)">days in a row</span>`}</div></div>
  <a class="card pad" href="#/words" style="color:var(--text)"><div class="cap muted spread" style="gap:4px;white-space:nowrap">Words to learn${icon.chev()}</div>
  <div class="row" style="gap:8px;margin-top:8px">${words.length ? `<span class="bignum blue">${wordsWeek || words.length}</span><span style="font-size:13px;font-weight:700;color:var(--muted)">${wordsWeek ? 'this week' : 'saved'}</span>` : `<span class="bignum blue">0</span><span style="font-size:13px;font-weight:700;color:var(--muted)">saved</span>`}</div></a>
</div>`}
${list.map(suspectCard).join('')}
${firstDay ? '' : `<div class="section-head"><h2>My Day</h2><div class="muted" style="font-size:13px;font-weight:700">${esc(dayLabel(k))}</div></div>
<div class="card m16 daylist">${rows.length ? rows.join('') : `<div class="empty-line">${isToday ? 'Nothing recorded yet today.' : 'Nothing recorded this day.'}</div>`}</div>`}
</div>
${navBar('today')}
</div>`;

  return {
    html,
    mount(root) {
      root.querySelectorAll('[data-act="sync"]').forEach((b) => b.addEventListener('click', () => runSync()));
      root.querySelectorAll('[data-include]').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try { await patchSession(b.dataset.include, { excluded: false }); toast('Scored.'); } catch (e) { toast(e.message, 5000); b.disabled = false; }
      }));
    },
  };
}

export { visible };
