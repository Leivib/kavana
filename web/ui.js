// Small UI helpers shared by every screen. No framework: screens return HTML strings
// and wire events with data-act attributes.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** A number is "valid" for display only when it is a finite number. */
export const ok = (n) => typeof n === 'number' && Number.isFinite(n);

export const TEFILLOS = ['shacharis', 'mincha', 'maariv'];
export const TNAME = { shacharis: 'Shacharis', mincha: 'Mincha', maariv: 'Maariv' };

/** Score color bucket: green >= 75, yellow 60-74, red < 60. */
export function bucket(pct) {
  if (!ok(pct)) return null;
  return pct >= 75 ? 'green' : pct >= 60 ? 'yellow' : 'red';
}
export function ringColor(pct) {
  const b = bucket(pct);
  return b === 'green' ? 'var(--green)' : b === 'yellow' ? 'var(--cell-yellow)' : b === 'red' ? 'var(--cell-red)' : 'var(--track)';
}
export function chipStyle(pct) {
  const b = bucket(pct);
  if (b === 'green') return 'background:var(--green);color:var(--on-color)';
  if (b === 'yellow') return 'background:var(--cell-yellow);color:var(--cell-on)';
  if (b === 'red') return 'background:var(--cell-red);color:var(--cell-on)';
  return 'background:var(--track);color:var(--faint)';
}
export function cellStyle(pct) {
  const b = bucket(pct);
  if (b === 'green') return 'background:var(--cell-green);color:var(--cell-on)';
  if (b === 'yellow') return 'background:var(--cell-yellow);color:var(--cell-on)';
  if (b === 'red') return 'background:var(--cell-red);color:var(--cell-on)';
  return 'background:var(--track);color:var(--faint)';
}

/** Ring SVG. size 104 (Today) uses r45/stroke 8, size 190 (detail) r84/stroke 13, as in the design. */
// each tefillah has its own color: Shacharis green, Mincha blue, Maariv orange
export const TEF_COLOR = { shacharis: 'var(--green)', mincha: 'var(--blue)', maariv: 'var(--orange)', Shacharis: 'var(--green)', Mincha: 'var(--blue)', Maariv: 'var(--orange)' };
export function tefChipStyle(tef, pct) {
  if (!ok(pct)) return 'background:var(--track);color:var(--muted)';
  return `background:${TEF_COLOR[tef] || 'var(--green)'};color:var(--on-color)`;
}
export function ringSvg(size, pct, color) {
  const big = size >= 150;
  const r = big ? 84 : 45, sw = big ? 13 : 8, c = size / 2;
  const circ = 2 * Math.PI * r;
  let arc = '';
  if (ok(pct) && pct > 0) {
    const len = Math.max(0, Math.min(100, pct)) / 100 * circ;
    arc = `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${color || ringColor(pct)}" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)} ${circ.toFixed(1)}"></circle>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--track)" stroke-width="${sw}"></circle>${arc}</svg>`;
}

export const icon = {
  cog: (c = 'var(--text)') => `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="${c}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`,
  left: (c = 'var(--muted)') => `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M9 2L4 7l5 5" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"></path></svg>`,
  right: (c = 'var(--muted)') => `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2l5 5-5 5" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"></path></svg>`,
  back: () => `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M13 3l-7 7 7 7" fill="none" stroke="var(--text)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></path></svg>`,
  more: () => `<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle cx="5" cy="11" r="1.9" fill="var(--text)"></circle><circle cx="11" cy="11" r="1.9" fill="var(--text)"></circle><circle cx="17" cy="11" r="1.9" fill="var(--text)"></circle></svg>`,
  check: (c = 'var(--text)') => `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.5l3 3 6-7" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg>`,
  chev: () => `<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="var(--muted)" stroke-width="1.8" stroke-linecap="round"></path></svg>`,
  gear: () => `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="2.8" fill="none" stroke="var(--text)" stroke-width="1.6"></circle><path d="M10 1.8v2.4M10 15.8v2.4M1.8 10h2.4M15.8 10h2.4M4.2 4.2l1.7 1.7M14.1 14.1l1.7 1.7M4.2 15.8l1.7-1.7M14.1 5.9l1.7-1.7" stroke="var(--text)" stroke-width="1.6" stroke-linecap="round"></path></svg>`,
  pen: (dot) => `<svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true"><rect x="5" y="1" width="6" height="16" rx="3" fill="none" stroke="var(--muted)" stroke-width="1.6"></rect>${dot ? `<circle cx="13.5" cy="3.5" r="2.5" fill="${dot}"></circle>` : ''}</svg>`,
  clock: () => `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" fill="none" stroke="var(--muted)" stroke-width="1.6"></circle><path d="M10 6v4l3 2" fill="none" stroke="var(--muted)" stroke-width="1.6" stroke-linecap="round"></path></svg>`,
  wave: () => `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 12c3-6 5-6 8 0s5 6 8 0" fill="none" stroke="var(--muted)" stroke-width="1.6" stroke-linecap="round"></path></svg>`,
  lines: () => `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h9" stroke="var(--muted)" stroke-width="1.6" stroke-linecap="round"></path></svg>`,
  mark: () => `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="3.5" fill="var(--blue)"></circle><circle cx="10" cy="10" r="7.5" fill="none" stroke="var(--blue)" stroke-width="1.4" stroke-opacity="0.5"></circle></svg>`,
  close: () => `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14" stroke="var(--text)" stroke-width="2" stroke-linecap="round"></path></svg>`,
};

export function navBar(active) {
  const col = (k) => (k === active ? 'var(--text)' : 'var(--muted)');
  const cur = (k) => (k === active ? ' aria-current="page"' : '');
  return `<nav class="nav" aria-label="Main">
<a href="#/today"${cur('today')}><svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M3 10l8-6 8 6v9H3z" fill="none" stroke="${col('today')}" stroke-width="1.8" stroke-linejoin="round"></path><path d="M7 15l3-3 2 2 3-4" fill="none" stroke="${col('today')}" stroke-width="1.6" stroke-linecap="round"></path></svg><span>Today</span></a>
<a href="#/week"${cur('week')}><svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><rect x="3" y="12" width="3" height="7" rx="1" fill="${col('week')}"></rect><rect x="9.5" y="8" width="3" height="11" rx="1" fill="${col('week')}"></rect><rect x="16" y="4" width="3" height="15" rx="1" fill="${col('week')}"></rect></svg><span>Week</span></a>
<a href="#/words"${cur('words')}><svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M4 4h6a2 2 0 012 2v12a2 2 0 00-2-2H4zM18 4h-6v14a2 2 0 012-2h4z" fill="none" stroke="${col('words')}" stroke-width="1.7" stroke-linejoin="round"></path></svg><span>Words</span></a>
</nav>`;
}

/** Header with a back button, a centered title and an optional right button. */
export function backBar(title, sub = '', right = '<div style="width:44px"></div>', backHref = '') {
  return `<div class="topbar tight">
<button class="iconbtn" data-act="back" ${backHref ? `data-href="${esc(backHref)}"` : ''} aria-label="Back">${icon.back()}</button>
<div class="title-center"><div class="lbl">${esc(title)}</div>${sub ? `<div style="font-size:12px;font-weight:600;color:var(--muted);margin-top:3px">${esc(sub)}</div>` : ''}</div>
${right}
</div>`;
}

// ---------- time formatting ----------
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function keyToDate(k) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(k, n) {
  const d = keyToDate(k);
  d.setDate(d.getDate() + n);
  return dayKey(d.getTime());
}
export function clock(ms, withAmPm = true) {
  if (!ok(ms)) return '';
  const d = new Date(ms);
  let h = d.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${String(d.getMinutes()).padStart(2, '0')}${withAmPm ? ' ' + ap : ''}`;
}
export function timeRange(a, b) {
  if (!ok(a)) return '';
  if (!ok(b)) return clock(a);
  const sameAp = new Date(a).getHours() >= 12 === new Date(b).getHours() >= 12;
  return `${clock(a, !sameAp)} – ${clock(b)}`;
}
export function hm(minutes) {
  if (!ok(minutes)) return '';
  const m = Math.round(minutes);
  // "5 min", "1 h 05": "0:05" read like five seconds
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dayLabel(k) {
  const d = keyToDate(k);
  return `${DOW[d.getDay()]}, ${MON[d.getMonth()]} ${d.getDate()}`;
}
export function shortDate(ms) {
  const d = new Date(ms);
  return `${MON[d.getMonth()]} ${d.getDate()}`;
}
export function weekLabel(startKey) {
  const a = keyToDate(startKey), b = keyToDate(addDays(startKey, 6));
  return a.getMonth() === b.getMonth()
    ? `${MON[a.getMonth()]} ${a.getDate()} – ${b.getDate()}`
    : `${MON[a.getMonth()]} ${a.getDate()} – ${MON[b.getMonth()]} ${b.getDate()}`;
}
export function weekStart(k) {
  const d = keyToDate(k);
  return addDays(k, -d.getDay());
}
export function ago(ms) {
  if (!ok(ms)) return '';
  if (dayKey(ms) === dayKey(Date.now())) return clock(ms, false);
  return shortDate(ms);
}

// ---------- sheet / toast / banner ----------
export function openSheet(html, onMount, onClose) {
  const shade = document.createElement('div');
  shade.className = 'shade';
  shade.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  const prevFocus = document.activeElement;
  const close = () => {
    if (!shade.isConnected) return;
    shade.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
    prevFocus?.focus?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  shade.addEventListener('click', (e) => { if (e.target === shade) close(); });
  document.addEventListener('keydown', onKey);
  document.getElementById('app').appendChild(shade);
  const sheet = shade.querySelector('.sheet');
  onMount?.(sheet, close);
  sheet.querySelector('button, input, select, a')?.focus?.();
  return close;
}

export function confirmSheet(title, text, yesLabel, danger = false) {
  return new Promise((resolve) => {
    let answer = false;
    openSheet(`<h3>${esc(title)}</h3><p class="hint" style="font-size:15px">${esc(text)}</p>
<div class="seg" style="margin-top:16px"><button data-v="0">Cancel</button><button data-v="1" style="${danger ? 'background:var(--danger);border-color:var(--danger);color:#fff' : 'background:var(--blue);border-color:var(--blue);color:#fff'}">${esc(yesLabel)}</button></div>`,
    (sheet, close) => {
      sheet.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => { answer = b.dataset.v === '1'; close(); }));
    }, () => resolve(answer));
  });
}

let toastTimer = 0;
export function toast(msg, ms = 3200) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

export function banner(msg) {
  const app = document.getElementById('app');
  let el = app.querySelector('.banner');
  if (!msg) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.className = 'banner';
    el.setAttribute('role', 'status');
    app.appendChild(el);
  }
  el.textContent = msg;
}
