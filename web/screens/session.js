import { store, sessionById, metricsOf, historyBefore, marksFor, patchSession, withMetrics } from '../store.js';
import { sectionInfo } from './marks.js';
import * as core from '../core.js';
import { esc, ok, TNAME, TEFILLOS, ringSvg, icon, backBar, timeRange, hm, openSheet, confirmSheet, toast, dayLabel, dayKey, TEF_COLOR } from '../ui.js';

const W = 324;

/** Pulls a delta (this session minus baseline) for one metric out of compareToBaseline()'s answer. */
export function deltaOf(cmp, metrics, key) {
  if (!cmp) return null;
  const v = cmp[key];
  if (ok(v)) return v;
  if (v && ok(v.delta)) return v.delta;
  if (v && ok(v.base) && ok(metrics[key])) return metrics[key] - v.base;
  if (v && ok(v.avg) && ok(metrics[key])) return metrics[key] - v.avg;
  return null;
}

/** Focus per minute (0-100). From the server's perMinute when present, else from detected drifts. */
function focusSeries(s) {
  if (Array.isArray(s.perMinute) && s.perMinute.length >= 2) {
    const v = s.perMinute.map((x) => (ok(x) ? x : x?.focus)).filter(ok);
    if (v.length >= 2) return { values: v, offset: 0 };
  }
  const d = s.detected;
  if (!d) return null;
  if (!d.window || !Array.isArray(d.drifts)) return null; // no motion data (e.g. imported history): no chart
  const start = d.window.start;
  const end = d.window.end;
  if (!ok(start) || !ok(end) || end - start < 120) return null;
  const values = [];
  for (let m0 = start; m0 < end; m0 += 60) {
    const m1 = Math.min(end, m0 + 60);
    let over = 0;
    for (const dr of d.drifts || []) over += Math.max(0, Math.min(m1, dr.t1) - Math.max(m0, dr.t0));
    values.push(Math.round(100 * (1 - Math.min(1, over / (m1 - m0)))));
  }
  return values.length >= 2 ? { values, offset: start, durSec: end - start } : null;
}

function smoothPath(pts) {
  if (pts.length < 2) return '';
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function chart(s) {
  const series = focusSeries(s);
  if (!series) return '';
  const vals = series.values;
  const n = vals.length;
  const durSec = series.durSec ?? (ok(s.startMs) && ok(s.endMs) ? (s.endMs - s.startMs) / 1000 : n * 60);
  const xOfSec = (t) => Math.max(0, Math.min(W, ((t - series.offset) / durSec) * W));
  const yOf = (v) => 70 - (Math.max(0, Math.min(100, v)) / 100) * 58;
  const pts = vals.map((v, i) => [(i / (n - 1)) * W, yOf(v)]);
  const yAtX = (x) => {
    const f = (x / W) * (n - 1);
    const i = Math.min(n - 2, Math.floor(f));
    return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * (f - i);
  };
  const line = smoothPath(pts);
  const drifts = (s.detected?.drifts || []).map((d) => xOfSec((d.t0 + d.t1) / 2));
  const markTimes = marksFor(s.id).map((m) => m.t).filter(ok);
  const marks = (markTimes.length ? markTimes : (s.detected?.marks || []).filter(ok)).map(xOfSec);

  // Section labels, only when the position estimate gave section start times.
  // Server/demo section start times when given; otherwise the sections of the marks (each
  // mark's position estimate), labelled where the mark is.
  let secs = (s.sections || []).filter((x) => ok(x.startSec));
  if (!secs.length && s.tefillah) {
    let prev = null;
    for (const mk of marksFor(s.id)) {
      if (!ok(mk.t) || !mk.section || mk.section === prev) continue;
      prev = mk.section;
      secs.push({ key: mk.section, name: sectionInfo(s.tefillah, mk.section)?.name || mk.section, startSec: mk.t, atMark: true });
    }
  }
  secs = secs.sort((a, b) => a.startSec - b.startSec);
  let labels = '';
  let lastEnd = -10;
  secs.forEach((sec, i) => {
    const x = xOfSec(sec.startSec);
    if (x < 0 || x > W - 20) return;
    const name = String(sec.name || sec.key || '').toUpperCase();
    const width = name.length * 6.6;
    const tx = Math.min(Math.max(sec.atMark ? x - width / 2 : x + (i === 0 ? 2 : 8), 2), W - width);
    if (tx < lastEnd + 6) return;
    lastEnd = tx + width;
    const nextX = secs[i + 1] ? xOfSec(secs[i + 1].startSec) : W;
    const hasDrift = drifts.some((dx) => dx >= x && dx < nextX);
    if (i > 0 || sec.atMark) labels += `<line x1="${x.toFixed(1)}" y1="0" x2="${x.toFixed(1)}" y2="74" stroke="var(--border)" stroke-dasharray="2 4"></line>`;
    labels += `<text x="${tx.toFixed(1)}" y="90" fill="${hasDrift ? 'var(--orange)' : 'var(--muted)'}" font-size="10" font-weight="700" font-family="Manrope">${esc(name)}</text>`;
  });
  const h = secs.length ? 96 : 78;
  const marksHref = marksFor(s.id).length ? `#/marks/${encodeURIComponent(s.id)}` : '';
  const desc = `Focus over ${n} minutes. ${drifts.length} drift${drifts.length === 1 ? '' : 's'}, ${marks.length} mark${marks.length === 1 ? '' : 's'}.`;
  return `<div class="card m16 chartcard">
<div class="spread"><div class="cap">Focus, minute by minute</div>${marksHref ? `<a class="cap blue" href="${marksHref}" style="min-height:32px;display:flex;align-items:center;margin:-8px 0">Words ›</a>` : ''}</div>
<svg width="100%" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(desc)}" style="display:block;margin-top:10px">
${labels}
<path d="${line} L${W},74 L0,74 Z" fill="var(--green)" fill-opacity="0.18"></path>
<path d="${line}" fill="none" stroke="var(--green)" stroke-width="2.5" stroke-linecap="round"></path>
${drifts.map((x) => `<circle cx="${x.toFixed(1)}" cy="${yAtX(x).toFixed(1)}" r="4.5" fill="var(--card)" stroke="var(--orange)" stroke-width="2.2"></circle>`).join('')}
${marks.map((x) => `<circle cx="${x.toFixed(1)}" cy="${Math.max(6, yAtX(x) - 4).toFixed(1)}" r="5" fill="var(--blue)"></circle>`).join('')}
</svg></div>`;
}

function arrow(delta, goodWhenUp, eps) {
  if (!ok(delta) || Math.abs(delta) < eps) return '<span class="arr"></span>';
  const up = delta > 0;
  const good = up === goodWhenUp;
  return `<span class="arr" style="color:${good ? 'var(--green)' : 'var(--orange)'}" aria-label="${up ? 'up' : 'down'} vs your last 30 days">${up ? '▲' : '▼'}</span>`;
}

export function render(params) {
  const s = sessionById(params[0]);
  if (!s || s.deleted) {
    return { html: `<div class="screen">${backBar('Not found', '', undefined, '#/today')}<div class="scroll"><p class="empty-line" style="text-align:center;margin-top:40px">This davening is no longer here.</p></div></div>` };
  }
  const m = metricsOf(s);
  const history = historyBefore(s).map(withMetrics);
  const cmpAll = s.tefillah ? core.compare(withMetrics(s), history) : null;
  const hasBase = (cmpAll?.n ?? 0) >= 3;
  const cmp = hasBase ? cmpAll : null;
  const pct = s.excluded ? null : m.focusPct;
  const dPct = hasBase ? deltaOf(cmp, m, 'focusPct') : null;
  const sub = s.timeUnknown || !ok(s.startMs) ? 'Time unknown' : `${dayKey(s.startMs) === dayKey(Date.now()) ? '' : dayLabel(dayKey(s.startMs)) + ' · '}${timeRange(s.startMs, s.endMs)}`;
  const marks = marksFor(s.id);
  const markCount = ok(m.marks) ? m.marks : marks.length || null;

  let coachMsg = null;
  if (!s.excluded && s.tefillah) coachMsg = core.coachFor(withMetrics(s), history)?.text || null;

  let vsLine = '';
  if (ok(dPct) && ok(pct)) {
    const r = Math.round(dPct);
    vsLine = r === 0
      ? `<div style="font-size:12px;font-weight:800;color:var(--muted)">Same as usual</div>`
      : `<div style="font-size:12px;font-weight:800;color:${r > 0 ? 'var(--green)' : 'var(--orange)'}">${r > 0 ? '▲' : '▼'} ${Math.abs(r)} vs your average</div>`;
  } else if (s.excluded) {
    vsLine = `<div style="font-size:12px;font-weight:800;color:var(--muted)">Not counted</div>`;
  }

  const row = (ic, label, val, arr, valStyle = '') => (val === '–' || val === '') ? '' :
    `<div class="mrow">${ic}<div class="lbl" style="flex:1">${label}</div><div class="val" style="${valStyle}">${val}</div>${arr}</div>`;

  const pickTef = !s.tefillah
    ? `<div class="card m16 pad" style="margin-top:12px"><div class="cap muted">Which tefillah was this?</div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px">${TEFILLOS.map((t) => `<button class="btn small" data-tef="${t}">${TNAME[t]}</button>`).join('')}</div></div>`
    : '';

  const html = `<div class="screen">
${backBar(s.tefillah ? TNAME[s.tefillah] + ' ▾' : 'Davening', sub, `<button class="iconbtn" data-act="menu" aria-label="More options">${icon.more()}</button>`, '#/today')}
<div class="scroll">
${pickTef}
${(s.storageLimited || s.detect?.storageLimited) ? `<div class="card m16 pad" style="margin-top:12px"><p style="font-size:14px;line-height:1.45;color:var(--muted);margin:0">The pen skipped some movements in this recording (it hit its per-minute limit or ran low on space), so the counts may be a little low. Syncing every day keeps it from running low.</p></div>` : ''}
${s.suspect && s.excluded && !s.excludedByUser ? `<div class="card m16 pad" style="margin-top:12px;border-color:var(--orange)"><p style="font-size:14px;line-height:1.45;color:var(--body);margin:0">Not scored: ${esc(s.suspect)}</p><button class="btn small block" data-act="include" style="margin-top:10px">It was davening, score it</button></div>` : ''}
<div class="ring" style="width:190px;height:190px;margin:10px auto 0">${ringSvg(190, pct, TEF_COLOR[s.tefillah])}
<div class="in"><div class="cap" style="color:var(--muted)">Kavana</div>
${ok(pct) ? `<div style="font-size:58px;font-weight:800;letter-spacing:-0.03em;line-height:1.05">${Math.round(pct)}<span style="font-size:26px">%</span></div>` : `<div style="font-size:24px;font-weight:800;color:var(--muted);line-height:1.6">${s.excluded ? 'Not scored' : 'No score'}</div>`}
${vsLine}</div></div>
<div class="card m16 metrics">
${row(icon.clock(), 'Time davened', hm(m.minutes), hasBase ? arrow(deltaOf(cmp, m, 'minutes'), true, 1) : '<span class="arr"></span>')}
${row(icon.wave(), 'Times drifted', ok(m.drifts) ? m.drifts : '–', hasBase ? arrow(deltaOf(cmp, m, 'drifts'), false, 0.5) : '<span class="arr"></span>')}
${row(icon.lines(), 'Lines a minute', ok(m.lpm) ? m.lpm.toFixed(1) : '–', hasBase ? arrow(deltaOf(cmp, m, 'lpm'), true, 0.1) : '<span class="arr"></span>')}
${row(icon.mark(), 'Marked to learn', ok(markCount) ? markCount : '–', '<span class="arr" style="color:var(--muted);font-size:10px">●</span>', 'color:var(--blue)')}
</div>
${hasBase ? `<div class="legend"><span style="color:var(--green)">▲</span><span style="color:var(--orange)">▼</span><span style="color:var(--text)">${ok(s.startMs) && new Date(s.startMs).toDateString() === new Date().toDateString() ? 'Today' : 'This one'}</span> vs. your last 30 days</div>` : `<div class="legend">Arrows show up after 3 davenings to compare with.</div>`}
${chart(s)}
${coachMsg ? `<div class="note m16">${esc(coachMsg)}</div>` : ''}
${ok(s.feeling) || s.label ? `<div class="legend" style="margin-top:12px;gap:10px">${s.label ? '<span class="cap" style="border:1px solid var(--blue);color:var(--blue);border-radius:999px;padding:4px 10px;font-size:10px">Labeled</span>' : ''}${ok(s.feeling) ? `<span>How it felt: ${s.feeling} of 5</span>` : ''}</div>` : ''}
</div>
</div>`;

  return {
    html,
    mount(root) {
      root.querySelectorAll('[data-tef]').forEach((b) => b.addEventListener('click', () => save(s.id, { tefillah: b.dataset.tef })));
      root.querySelector('[data-act="menu"]').addEventListener('click', () => menu(s));
      root.querySelector('[data-act="include"]')?.addEventListener('click', () => save(s.id, { excluded: false }, 'Scored.'));
      // one tap on the tefillah name changes it
      const tc = root.querySelector('.title-center');
      if (tc && s.tefillah) { tc.setAttribute('role', 'button'); tc.tabIndex = 0; tc.setAttribute('aria-label', `${TNAME[s.tefillah]}. Change tefillah`); tc.classList.add('tappable');
        tc.addEventListener('click', () => pickTefillah(s)); tc.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickTefillah(s); } }); }
    },
  };
}

async function save(id, patch, msg) {
  try {
    await patchSession(id, patch);
    if (msg) toast(msg);
    return true;
  } catch (e) {
    toast(e.message, 5000);
    return false;
  }
}

function menu(s) {
  openSheet(`<h3>${esc(s.tefillah ? TNAME[s.tefillah] : 'This davening')}</h3>
<button class="menuitem" data-m="count">${s.excluded ? 'Count this one again' : "Don't count this one"}</button>
<button class="menuitem" data-m="tef">Change tefillah</button>
<button class="menuitem" data-m="feel">How did it feel${ok(s.feeling) ? ` <span class="muted" style="margin-left:auto">${s.feeling} of 5</span>` : ''}</button>
<button class="menuitem" data-m="label">Label for tuning${s.label ? ' <span class="muted" style="margin-left:auto">labeled</span>' : ''}</button>
<button class="menuitem" data-m="del" style="color:var(--danger)">Delete</button>`, (sheet, close) => {
    sheet.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      close();
      const k = b.dataset.m;
      if (k === 'count') save(s.id, { excluded: !s.excluded }, s.excluded ? 'Counted again.' : "This one won't count in your scores.");
      if (k === 'tef') pickTefillah(s);
      if (k === 'feel') pickFeeling(s);
      if (k === 'label') labelForm(s);
      if (k === 'del') {
        const yes = await confirmSheet('Delete this davening?', 'It will be removed from your days and scores.', 'Delete', true);
        if (yes) {
          if (await save(s.id, { deleted: true }, 'Deleted.')) location.hash = '#/today';
        }
      }
    });
  });
}

/** What really happened, typed by the owner, so the detection rules can be tuned against it. */
function labelForm(s) {
  const L = s.label || {};
  const field = (id, label, val, mode = 'numeric') => `<label class="field"><span class="cap">${label}</span><input class="input" id="${id}" inputmode="${mode}" autocomplete="off" value="${esc(val ?? '')}"></label>`;
  openSheet(`<h3>Label for tuning</h3><p class="hint">Write what really happened. Leave anything you don't know empty.</p>
${field('lm', 'How long was it really (minutes)', L.minutes)}
${field('lk', 'How many marks did you make', L.marks)}
${field('ll', 'Lines (only if you counted, e.g. a one-page test)', L.lines)}
${field('lw', 'Where (e.g. around Ashrei)', L.where, 'text')}
<button class="btn primary block" id="lsave" style="margin-top:14px">Save label</button>`, (sheet, close) => {
    sheet.querySelector('#lsave').addEventListener('click', async () => {
      const label = {};
      const n = (id) => { const v = sheet.querySelector('#' + id).value.trim().replace(',', '.'); return v === '' ? null : Number(v); };
      for (const [id, k] of [['lm', 'minutes'], ['lk', 'marks'], ['ll', 'lines']]) {
        const v = n(id);
        if (v === null) continue;
        if (!Number.isFinite(v) || v < 0) { toast('Use a number, or leave it empty.'); sheet.querySelector('#' + id).focus(); return; }
        label[k] = v;
      }
      const where = sheet.querySelector('#lw').value.trim();
      if (where) label.where = where;
      if (!Object.keys(label).length) { toast('Fill in at least one box.'); return; }
      close();
      save(s.id, { label }, 'Label saved. Thank you!');
    });
  });
}

function pickTefillah(s) {
  openSheet(`<h3>Which tefillah was this?</h3>${TEFILLOS.map((t) => `<button class="menuitem" data-t="${t}">${TNAME[t]}${s.tefillah === t ? ' <span class="muted" style="margin-left:auto">now</span>' : ''}</button>`).join('')}`, (sheet, close) => {
    sheet.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => { close(); save(s.id, { tefillah: b.dataset.t }, `Changed to ${TNAME[b.dataset.t]}.`); }));
  });
}

function pickFeeling(s) {
  const words = ['', 'Hard', '', 'Okay', '', 'Great'];
  openSheet(`<h3>How did it feel?</h3><p class="hint">1 is hard, 5 is great. Only you see this.</p>
<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-top:12px">${[1, 2, 3, 4, 5].map((n) => `<button class="btn" data-f="${n}" style="flex-direction:column;gap:0;min-height:60px;${s.feeling === n ? 'background:var(--blue);border-color:var(--blue);color:#fff' : ''}"><span style="font-size:20px">${n}</span><span style="font-size:10px;font-weight:700">${words[n]}</span></button>`).join('')}</div>`, (sheet, close) => {
    sheet.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => { close(); save(s.id, { feeling: Number(b.dataset.f) }, 'Saved.'); }));
  });
}

export { store };
