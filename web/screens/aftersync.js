// After a sync: 1) what the pen saw (raw counts next to final numbers), 2) three quick
// yes/no questions per davening, 3) one card per mark.
import { store, sessionById, metricsOf, marksFor, postCheckin } from '../store.js';
import { markCard, wireMarkCards } from './marks.js';
import { esc, ok, TNAME, timeRange, toast } from '../ui.js';

export const keepOnChange = true;

const QUESTIONS = [
  ['minyan', 'Davened with a minyan?'],
  ['bedBefore11', 'In bed before 11 last night?'],
  ['phoneBefore', 'Used your phone before davening?'],
];

let step = 0;
let answers = {};
let forSync = null;

function countsHtml(c) {
  if (!c) return '<p class="hint">The counts show up once your Kavana server has looked at this recording.</p>';
  const part = (n, label) => (ok(n) ? `<b style="color:var(--text)">${n}</b> ${label}` : null);
  const tapLine = [part(c.spikes, 'sharp taps seen'), part(c.taps, 'taps accepted'), part(c.marks, c.marks === 1 ? 'mark' : 'marks')].filter(Boolean).join(' → ');
  const lineBits = [part(c.seen, 'seen'), part(c.rejected, 'not counted'), part(c.lines, 'counted')].filter(Boolean).join(', ');
  return `${tapLine ? `<div class="listrow" style="font-size:14px;font-weight:600;color:var(--muted);line-height:1.5"><span>Taps: ${tapLine}</span></div>` : ''}
${lineBits ? `<div class="listrow" style="font-size:14px;font-weight:600;color:var(--muted);line-height:1.5"><span>Line returns: ${lineBits}</span></div>` : ''}`;
}

export function render() {
  const ls = store.lastSync;
  if (!ls) {
    return { html: `<div class="screen"><div class="scroll"><div class="m16" style="margin-top:60px;text-align:center"><p class="empty-line">Nothing new from the pen right now.</p><a class="btn" href="#/today">Back to Today</a></div></div></div>` };
  }
  if (forSync !== ls) { forSync = ls; step = 0; answers = {}; }
  const sessions = ls.sessionIds.map(sessionById).filter(Boolean);
  const asks = sessions.filter((s) => s.tefillah);
  const marks = sessions.flatMap((s) => marksFor(s.id));
  const steps = ['summary', ...(asks.length ? ['questions'] : []), ...(marks.length ? ['marks'] : [])];
  if (step >= steps.length) step = steps.length - 1;
  const cur = steps[step];
  const last = step === steps.length - 1;

  let body = '';
  if (cur === 'summary') {
    const n = sessions.length || ls.summaries.length;
    body = `<h2 style="font-size:22px;margin:16px 4px 0">Synced ${n} davening${n === 1 ? '' : 's'}</h2>
${ls.offline ? `<div class="note" style="border-color:var(--orange)">Saved on this phone. ${esc(ls.why || "It will upload to your Kavana server as soon as you're online.")}</div>` : ''}
${ls.summaries.map((sm) => {
      const s = sm.sessionId ? sessionById(sm.sessionId) : null;
      const m = s ? metricsOf(s) : null;
      const title = s ? `${s.tefillah ? TNAME[s.tefillah] : 'Davening'}${ok(s.startMs) ? ' · ' + timeRange(s.startMs, s.endMs) : ''}` : sm.label;
      return `<div class="card pad" style="margin-top:12px">
<div class="spread"><div class="cap">${esc(title)}</div>${ok(m ? m.focusPct : sm.focusPct) ? `<div style="font-size:20px;font-weight:800">${Math.round(m ? m.focusPct : sm.focusPct)}%</div>` : ''}</div>
${countsHtml(sm.counts)}
</div>`;
    }).join('')}
<p class="hint" style="margin:10px 4px 0">"Seen" is everything the pen noticed. Only movements that pass the rules are counted.</p>`;
  } else if (cur === 'questions') {
    body = `<h2 style="font-size:22px;margin:16px 4px 0">Three quick questions</h2>
<p class="hint" style="margin:6px 4px 0">These show you what helps your kavana, on the Week screen.</p>
${asks.map((s) => `<div class="card pad" style="margin-top:12px"><div class="cap">${TNAME[s.tefillah]}${ok(s.startMs) ? ' · ' + esc(timeRange(s.startMs, s.endMs)) : ''}</div>
${QUESTIONS.map(([k, label]) => {
      const v = answers[s.id]?.[k];
      return `<div style="margin-top:12px"><div style="font-weight:700;font-size:15px">${label}</div>
<div class="seg" style="margin-top:8px" role="group" aria-label="${esc(label)}"><button data-s="${esc(s.id)}" data-k="${k}" data-v="1" aria-pressed="${v === true}">Yes</button><button data-s="${esc(s.id)}" data-k="${k}" data-v="0" aria-pressed="${v === false}">No</button></div></div>`;
    }).join('')}</div>`).join('')}`;
  } else {
    body = `<h2 style="font-size:22px;margin:16px 4px 0">Your marks</h2>
<p class="hint" style="margin:6px 4px 0">Is the guess right? Tap ✓, or pick where you were. Then look up the words.</p>
<div id="mk">${marks.map(markCard).join('')}</div>`;
  }

  const html = `<div class="screen">
<div class="topbar tight"><a class="iconbtn" href="#/today" aria-label="Close">✕</a>
<div class="stepdots" aria-label="Step ${step + 1} of ${steps.length}">${steps.map((_, i) => `<i class="${i === step ? 'on' : ''}"></i>`).join('')}</div><div style="width:44px"></div></div>
<div class="scroll"><div class="m16">${body}</div></div>
<div style="padding:12px 16px calc(16px + env(safe-area-inset-bottom));display:flex;gap:10px;border-top:1px solid var(--border);background:var(--bar)">
${cur === 'questions' ? '<button class="btn" data-act="skip" style="flex:1">Skip</button>' : ''}
<button class="btn primary" data-act="next" style="flex:2">${cur === 'questions' ? 'Save answers' : last ? 'Done' : 'Next'}</button>
</div>
</div>`;

  return {
    html,
    mount(root) {
      const rerender = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
      root.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
        (answers[b.dataset.s] ||= {})[b.dataset.k] = b.dataset.v === '1';
        b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      }));
      const mk = root.querySelector('#mk');
      if (mk) wireMarkCards(mk);
      const advance = () => {
        if (last) { location.hash = '#/today'; return; }
        step++;
        rerender();
      };
      root.querySelector('[data-act="skip"]')?.addEventListener('click', advance);
      root.querySelector('[data-act="next"]').addEventListener('click', async (e) => {
        if (cur === 'questions') {
          e.target.disabled = true;
          try {
            for (const s of asks) {
              const a = answers[s.id];
              if (a && Object.keys(a).length) await postCheckin({ sessionId: s.id, minyan: a.minyan ?? null, bedBefore11: a.bedBefore11 ?? null, phoneBefore: a.phoneBefore ?? null });
            }
          } catch (err) {
            toast(err.message, 5000);
            e.target.disabled = false;
            return;
          }
        }
        advance();
      });
    },
  };
}
