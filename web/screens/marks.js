// "Where were you when you marked?" cards. Used on its own (#/marks...) and inside the
// after-sync flow.
import { store, sessionById, marksFor, visible, sessionDay, confirmMark } from '../store.js';
import * as core from '../core.js';
import { esc, ok, TNAME, backBar, clock, openSheet, toast, icon } from '../ui.js';

export function confidenceWord(c, level) {
  if (level) return confidenceWord(String(level));
  if (typeof c === 'string') {
    const w = c.toLowerCase();
    if (w.startsWith('likel') || w === 'high') return 'Likely';
    if (w.startsWith('maybe') || w === 'medium') return 'Maybe';
    return 'Guess';
  }
  if (!ok(c)) return 'Guess';
  return c >= 0.7 ? 'Likely' : c >= 0.4 ? 'Maybe' : 'Guess';
}

export function sectionInfo(tef, key) {
  return core.sections(tef).find((s) => s.key === key) || null;
}

export function markCard(m, i) {
  const s = sessionById(m.sessionId);
  const tef = s?.tefillah;
  const at = s && ok(s.startMs) && ok(m.t) ? clock(s.startMs + m.t * 1000) : '';
  const sec = tef ? sectionInfo(tef, m.section) : null;
  const word = confidenceWord(m.confidence, m.level || m.position?.level);
  const wordColor = word === 'Likely' ? 'var(--green)' : word === 'Maybe' ? 'var(--cell-yellow)' : 'var(--muted)';
  const title = `Mark ${i + 1}${tef ? ' · ' + TNAME[tef] : ''}${at ? ' · ' + at : ''}`;
  if (!tef) {
    return `<div class="card pad" style="margin-top:10px"><div class="cap muted">${esc(title)}</div>
<p class="hint">Pick the tefillah for this davening first.</p>
<a class="btn small" href="#/session/${encodeURIComponent(m.sessionId)}" style="margin-top:8px">Pick tefillah</a></div>`;
  }
  if (m.confirmed) {
    return `<div class="card pad" style="margin-top:10px"><div class="cap muted">${esc(title)}</div>
<div class="spread" style="margin-top:8px"><div class="row" style="gap:8px;min-width:0">${icon.check('var(--green)')}<span style="font-weight:800">${esc(sec?.name || m.section || 'Unknown part')}</span>${sec?.he ? `<span class="he muted" style="font-size:17px">${esc(sec.he)}</span>` : ''}</div>
${sec ? `<a class="btn small" href="#/read/${tef}/${encodeURIComponent(sec.key)}?m=${encodeURIComponent(m.id)}">Read it</a>` : ''}</div></div>`;
  }
  return `<div class="card pad" style="margin-top:10px" data-mark="${esc(m.id)}"><div class="cap muted">${esc(title)}</div>
<div style="margin-top:8px;font-size:13px;font-weight:700;color:var(--muted)">Best guess <span style="color:${wordColor};margin-left:6px" class="cap">${word}</span></div>
<div class="row" style="margin-top:4px;gap:8px"><span style="font-size:20px;font-weight:800">${esc(sec?.name || 'Not sure')}</span>${sec?.he ? `<span class="he muted" style="font-size:19px">${esc(sec.he)}</span>` : ''}</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px">
<button class="btn small green" data-ok="${esc(m.id)}" ${sec ? '' : 'disabled'} aria-label="Yes, it was ${esc(sec?.name || '')}">${icon.check('var(--on-color)')} That's right</button>
<button class="btn small" data-pick="${esc(m.id)}">Pick another</button>
</div></div>`;
}

/** Wires ✓ / pick buttons inside `root`. After confirming, opens that section's text. */
export function wireMarkCards(root, { openReader = true } = {}) {
  root.addEventListener('click', async (e) => {
    const okB = e.target.closest('[data-ok]');
    const pickB = e.target.closest('[data-pick]');
    if (okB) {
      const m = store.state.marks.find((x) => x.id === okB.dataset.ok);
      if (m) await doConfirm(m, m.section, openReader);
    } else if (pickB) {
      const m = store.state.marks.find((x) => x.id === pickB.dataset.pick);
      const s = m && sessionById(m.sessionId);
      if (!s?.tefillah) return;
      const list = core.sections(s.tefillah);
      openSheet(`<h3>Where were you?</h3><p class="hint">Pick the part of ${TNAME[s.tefillah]} you were at.</p>
${list.map((x) => `<button class="menuitem" data-sec="${esc(x.key)}"><span style="flex:1">${esc(x.name)}${x.key === m.section ? ' <span class="muted" style="font-size:13px">(best guess)</span>' : ''}</span>${x.he ? `<span class="he muted" style="font-size:17px">${esc(x.he)}</span>` : ''}</button>`).join('')}`, (sheet, close) => {
        sheet.querySelectorAll('[data-sec]').forEach((b) => b.addEventListener('click', () => { close(); doConfirm(m, b.dataset.sec, openReader); }));
      });
    }
  });
}

async function doConfirm(m, section, openReader) {
  try {
    await confirmMark(m.id, section);
    const s = sessionById(m.sessionId);
    if (openReader && s?.tefillah && sectionInfo(s.tefillah, section)) {
      location.hash = `#/read/${s.tefillah}/${encodeURIComponent(section)}?m=${encodeURIComponent(m.id)}`;
    } else toast('Saved.');
  } catch (e) {
    toast(e.message, 5000);
  }
}

export function render(params, q) {
  let list;
  let sub = '';
  if (params[0]) {
    list = marksFor(params[0]);
    const s = sessionById(params[0]);
    sub = s?.tefillah ? TNAME[s.tefillah] : '';
  } else {
    const ids = new Set(visible().filter((s) => !q.d || sessionDay(s) === q.d).map((s) => s.id));
    list = store.state.marks.filter((m) => ids.has(m.sessionId) && (q.d ? true : !m.confirmed))
      .sort((a, b) => (sessionById(a.sessionId)?.startMs ?? 0) + (a.t ?? 0) * 1000 - ((sessionById(b.sessionId)?.startMs ?? 0) + (b.t ?? 0) * 1000));
  }
  const open = list.filter((m) => !m.confirmed).length;
  const html = `<div class="screen">
${backBar('Your marks', sub || (open ? `${open} to check` : ''), undefined, '#/today')}
<div class="scroll"><div class="m16">
<p class="hint" style="margin-top:14px">When you double-tap with the pen, the app guesses where you were. Tap ✓ if it's right, or pick the right place. Then you can look up the words.</p>
${list.length ? list.map(markCard).join('') : '<p class="empty-line" style="text-align:center">No marks here.</p>'}
</div></div></div>`;
  return { html, mount: (root) => wireMarkCards(root.querySelector('.scroll')) };
}
