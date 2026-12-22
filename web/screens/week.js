import { store, counted, sessionsOn, metricsOf, withMetrics } from '../store.js';
import { beforeFirstSync, welcomeCard } from './today.js';
import { runSync } from '../actions.js';
import * as core from '../core.js';
import { mainSession } from './today.js';
import { esc, ok, TEFILLOS, TNAME, icon, navBar, dayKey, addDays, weekStart, weekLabel, keyToDate, cellStyle } from '../ui.js';

const LABELS = { minyan: 'Davened with a minyan', bedBefore11: 'In bed before 11', phoneBefore: 'Phone before davening' };

function weekAvg(startKey) {
  const vals = [];
  for (let i = 0; i < 7; i++) {
    for (const s of sessionsOn(addDays(startKey, i))) {
      const p = metricsOf(s).focusPct;
      if (!s.excluded && ok(p)) vals.push(p);
    }
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

function dayAvg(k) {
  const vals = sessionsOn(k).filter((s) => !s.excluded).map((s) => metricsOf(s).focusPct).filter(ok);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

/** Accepts a few reasonable shapes from core/score.js factors(). */
export function normFactors(res) {
  const list = Array.isArray(res) ? res : res && typeof res === 'object' ? Object.entries(res).map(([key, v]) => ({ key, ...v })) : [];
  return list.map((f) => ({
    key: f.key,
    label: f.label || LABELS[f.key] || f.key,
    yes: f.yes ?? f.nYes ?? f.yesN ?? f.withN ?? null,
    no: f.no ?? f.nNo ?? f.noN ?? f.withoutN ?? null,
    delta: f.delta ?? f.deltaPct ?? f.diff ?? f.effect ?? null,
  })).filter((f) => ok(f.yes) && ok(f.no) && f.yes >= 3 && f.no >= 3 && ok(f.delta))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

function sparkline(points) {
  const have = points.map((v, i) => [i, v]).filter(([, v]) => ok(v));
  if (have.length < 3) return ''; // a trend needs at least 3 days
  const vs = have.map(([, v]) => v);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  const x = (i) => 4 + i * (142 / 6);
  const y = (v) => (hi - lo < 1 ? 36 : 58 - ((v - lo) / (hi - lo)) * 42);
  const path = have.map(([i, v], n) => `${n ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = have[have.length - 1][0];
  return `<svg width="150" height="70" viewBox="0 0 150 70" role="img" aria-label="Daily kavana this week">
${have.length > 1 ? `<path d="${path}" fill="none" stroke="var(--cell-green)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path>` : ''}
${have.map(([i, v]) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${i === last ? 5 : 3}" fill="var(--cell-green)"></circle>`).join('')}
</svg>`;
}

export function render(params, q) {
  const todayKey = dayKey(Date.now());
  const thisWeek = weekStart(todayKey);
  // sample week: open on the last full week so the grid is filled (this week has only started)
  const sampleStart = store.demo && keyToDate(todayKey).getDay() < 4 ? addDays(thisWeek, -7) : thisWeek;
  let wk = q.w && /^\d{4}-\d{2}-\d{2}$/.test(q.w) ? weekStart(q.w) : sampleStart;
  if (wk > thisWeek) wk = thisWeek;
  const isThis = wk === thisWeek;
  const avg = weekAvg(wk);
  const prev = weekAvg(addDays(wk, -7));
  const delta = ok(avg) && ok(prev) ? Math.round(avg - prev) : null;
  const days = Array.from({ length: 7 }, (_, i) => addDays(wk, i));
  const spark = sparkline(days.map(dayAvg));
  const nowH = new Date().getHours() + new Date().getMinutes() / 60;
  const END = { shacharis: 12, mincha: 19.5, maariv: 24 };

  const head = days.map((k) => `<div class="d" style="${k === todayKey ? 'color:var(--text)' : ''}">${'SMTWTFS'[keyToDate(k).getDay()]}</div>`).join('');
  const rows = TEFILLOS.map((t) => {
    const cells = days.map((k) => {
      const s = mainSession(sessionsOn(k), t);
      const isToday = k === todayKey;
      if (s) {
        const p = s.excluded ? null : metricsOf(s).focusPct;
        const ring = isToday ? ';box-shadow:0 0 0 2px var(--card),0 0 0 3.5px var(--text)' : '';
        return `<a class="c" href="#/session/${encodeURIComponent(s.id)}" style="${cellStyle(p)}${ring}" aria-label="${TNAME[t]} ${esc(k)}: ${ok(p) ? Math.round(p) + ' percent' : 'no score'}">${ok(p) ? Math.round(p) : ''}</a>`;
      }
      if (k > todayKey || (isToday && nowH < END[t])) return `<div class="c" style="border:1px dashed var(--faint)" aria-label="${TNAME[t]} ${esc(k)}: coming up"></div>`;
      return `<div class="c" style="background:var(--track);color:var(--faint)" aria-label="${TNAME[t]} ${esc(k)}: not recorded"></div>`;
    }).join('');
    return `<div class="lbl sm">${TNAME[t]}</div>${cells}`;
  }).join('');

  const facs = normFactors(core.factorsFor(store.state.checkins || [], counted().map(withMetrics)));
  const facHtml = facs.length
    ? `<div class="spread" style="margin:10px 2px 8px"><span class="cap" style="color:var(--orange);font-size:10px">▼ Hurts</span><span class="cap" style="color:var(--gtext);font-size:10px">Helps ▲</span></div>
<div style="display:flex;flex-direction:column;gap:6px">${facs.map((f) => {
        const d = Math.round(f.delta);
        const w = Math.min(50, Math.abs(d) * 3);
        const good = d >= 0;
        return `<div class="imp" role="img" aria-label="${esc(f.label)}: ${d >= 0 ? 'plus' : 'minus'} ${Math.abs(d)} percent (${f.yes} yes, ${f.no} no)"><div class="spread"><span class="lbl sm">${esc(f.label)}</span><span style="font-size:13px;font-weight:800;color:${good ? 'var(--gtext)' : 'var(--orange)'}">${d >= 0 ? '+' : '−'}${Math.abs(d)}%</span></div>
<div class="bar"><div style="${good ? 'left' : 'right'}:50%;width:${w}%;background:${good ? 'var(--cell-green)' : 'var(--orange)'}"></div></div></div>`;
      }).join('')}</div>`
    : `<p class="hint" style="margin:6px 2px 10px">After each sync you answer 3 quick questions. After a few davenings you'll see which ones help.</p>
<div style="display:flex;flex-direction:column;gap:6px">${['Davened with a minyan', 'In bed before 11', 'Phone before davening'].map((l) => `<div class="imp"><div class="spread"><span class="lbl sm" style="color:var(--muted)">${l}</span></div><div class="bar"></div></div>`).join('')}</div>`;

  const html = `<div class="screen">
<div class="topbar" style="justify-content:center">
  <div class="picker">
    <a class="arrow" href="#/week?w=${addDays(wk, -7)}" aria-label="Previous week">${icon.left()}</a>
    <div class="lbl pill">${esc(weekLabel(wk))}</div>
    ${isThis ? `<span class="arrow" aria-hidden="true">${icon.right('var(--faint)')}</span>` : `<a class="arrow" href="#/week?w=${addDays(wk, 7)}" aria-label="Next week">${icon.right()}</a>`}
  </div>
</div>
<div class="scroll">
${beforeFirstSync() ? welcomeCard() : `<div class="card m16" style="margin-top:18px;padding:16px 18px;display:flex;justify-content:space-between;align-items:center;min-height:106px">
<div>
<div class="cap muted">Weekly kavana</div>
${ok(avg) ? `<div style="font-size:46px;font-weight:800;letter-spacing:-0.03em;line-height:1.1">${Math.round(avg)}<span style="font-size:20px">%</span></div>` : `<div style="font-size:17px;font-weight:800;line-height:1.3;margin-top:8px">${isThis ? 'Your week starts with your first davening' : 'Nothing recorded this week'}</div><div style="font-size:13px;font-weight:600;color:var(--muted);margin-top:4px;max-width:230px">${isThis ? 'Your weekly score and trend appear here.' : 'Use the arrows to see other weeks.'}</div>`}
${ok(delta) ? `<div style="font-size:12px;font-weight:800;color:${delta >= 0 ? 'var(--gtext)' : 'var(--orange)'}">${delta === 0 ? 'Same as last week' : `${delta > 0 ? '▲' : '▼'} ${Math.abs(delta)} vs last week`}</div>` : ''}
</div>
${spark}
</div>
<div class="card m16 pad" style="margin-top:12px">
<div class="cap">Every tefillah</div>
<div class="wgrid"><div></div>${head}${rows}</div>
</div>
<div class="card m16" style="margin-top:12px;padding:14px 14px 12px">
<div class="cap" style="padding:0 2px">What affects your kavana</div>
${facHtml}
</div>`}
</div>
${navBar('week')}
</div>`;
  return { html, mount(root) { root.querySelectorAll('[data-act="sync"]').forEach((b) => b.addEventListener('click', () => runSync())); } };
}
