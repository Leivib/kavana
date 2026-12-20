import { store, quizStats, saveQuizStats } from '../store.js';
import { esc, backBar } from '../ui.js';

export const keepOnChange = true;
const LEN = 10;
let q = null;

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function newQuiz(words) {
  const stats = quizStats();
  // Words you got wrong, or never tried, come up more often.
  const weighted = words.flatMap((w) => {
    const st = stats[w.id] || {};
    const n = Math.max(1, 2 + (st.wrong || 0) * 2 - (st.right || 0));
    return Array(Math.min(6, n)).fill(w);
  });
  const order = [];
  const pool = shuffle(weighted.slice());
  for (const w of pool) { if (!order.includes(w)) order.push(w); if (order.length >= Math.min(LEN, words.length)) break; }
  return { order, i: 0, right: 0, picked: null, options: null };
}

function optionsFor(w, words) {
  const others = shuffle(words.filter((x) => x !== w && x.en && x.en !== w.en)).slice(0, 3);
  return shuffle([w, ...others]);
}

export function render() {
  const words = (store.state.words || []).filter((w) => w.he && w.en);
  if (words.length < 4) {
    q = null;
    return { html: `<div class="screen">${backBar('Quiz', '', undefined, '#/words')}<div class="scroll"><div class="m16 card pad" style="margin-top:20px"><p class="hint" style="font-size:15px;margin:0">The quiz needs at least 4 saved words with meanings. You have ${words.length}. Confirm a mark after a sync and double-tap words to save them.</p></div></div></div>` };
  }
  if (!q || q.done) q = newQuiz(words);
  return {
    html: `<div class="screen">${backBar('Quiz', '', undefined, '#/words')}<div class="scroll"><div class="m16" id="qz"></div></div></div>`,
    mount(root) { draw(root.querySelector('#qz'), words); },
  };
}

function draw(box, words) {
  if (q.i >= q.order.length) {
    q.done = true;
    box.innerHTML = `<div class="card pad" style="margin-top:24px;text-align:center"><div class="cap muted">You got</div>
<div class="counter" style="margin-top:10px">${q.right}<span style="font-size:24px;color:var(--muted)"> of ${q.order.length}</span></div>
<p class="hint" style="font-size:15px">${q.right === q.order.length ? 'Every one. Kol hakavod!' : 'The ones you missed will come up more often.'}</p></div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px"><a class="btn" href="#/words">Back to words</a><button class="btn primary" data-again>Again</button></div>`;
    box.querySelector('[data-again]').addEventListener('click', () => { q = newQuiz(words); draw(box, words); });
    return;
  }
  const w = q.order[q.i];
  if (!q.options) q.options = optionsFor(w, words);
  const answered = q.picked !== null;
  box.innerHTML = `<div class="cap muted" style="text-align:center;margin-top:18px">Word ${q.i + 1} of ${q.order.length}</div>
<div class="card" style="margin-top:12px;padding:28px 16px;text-align:center"><div class="he" style="font-size:44px;font-weight:700">${esc(w.he)}</div></div>
<p class="hint" style="text-align:center">What does it mean?</p>
<div style="display:flex;flex-direction:column;gap:8px" role="group" aria-label="Answers">
${q.options.map((o, k) => {
    let cls = '';
    if (answered && o === w) cls = 'right';
    else if (answered && k === q.picked) cls = 'wrong';
    return `<button class="qopt ${cls}" data-k="${k}" ${answered ? 'disabled style="opacity:1"' : ''}>${esc(o.en)}</button>`;
  }).join('')}
</div>
${answered ? '<button class="btn primary block" data-next style="margin-top:14px">Next</button>' : ''}`;
  box.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => {
    q.picked = Number(b.dataset.k);
    const good = q.options[q.picked] === w;
    if (good) q.right++;
    const stats = quizStats();
    const st = stats[w.id] || { right: 0, wrong: 0 };
    st[good ? 'right' : 'wrong']++;
    stats[w.id] = st;
    saveQuizStats(stats);
    draw(box, words);
  }));
  box.querySelector('[data-next]')?.addEventListener('click', () => {
    q.i++;
    q.picked = null;
    q.options = null;
    draw(box, words);
  });
}
