// Shows one section of the siddur in small chunks. Double-tap a Hebrew word to look it up
// and save it to Words.
import { store, addWord, sessionById } from '../store.js';
import { sectionInfo } from './marks.js';
import { sectionText, chunkSegments, lookupWord, plainHebrew, DEFAULT_ATTRIBUTION } from '../sefaria.js';
import { esc, ok, TNAME, backBar, openSheet, toast } from '../ui.js';

export const keepOnChange = true;

let st = { key: '', chunks: [], idx: 0, attribution: DEFAULT_ATTRIBUTION, error: '', loading: false };

export function render(params, q) {
  const [tef, key] = params;
  const sec = sectionInfo(tef, key);
  const mark = q.m ? store.state.marks.find((m) => m.id === q.m) : null;
  const html = `<div class="screen">
${backBar(sec?.name || 'Siddur', TNAME[tef] || '', undefined, '#/today')}
<div class="scroll"><div class="m16" id="rd"></div></div>
</div>`;
  return {
    html,
    mount(root) {
      const box = root.querySelector('#rd');
      const refs = sec?.refs?.length ? sec.refs : sec?.sefariaRef ? [sec.sefariaRef] : [];
      if (!refs.length) {
        box.innerHTML = '<p class="empty-line" style="text-align:center;margin-top:40px">This part has no text source yet.</p>';
        return;
      }
      const stKey = `${tef}/${key}`;
      if (st.key !== stKey) {
        st = { key: stKey, chunks: [], idx: 0, attribution: DEFAULT_ATTRIBUTION, error: '', loading: true, para: mark?.paragraph };
        load(refs, box, mark);
      }
      draw(box, { tef, key, mark });
    },
  };
}

async function load(refs, box, mark) {
  try {
    const parts = await Promise.all(refs.map(sectionText));
    st.chunks = chunkSegments(parts.flatMap((t) => t.segments));
    st.attribution = parts[0]?.attribution || DEFAULT_ATTRIBUTION;
    // Start near the paragraph the position estimate gave, when it gave one.
    if (ok(mark?.paragraph) && mark.paragraph > 0) st.idx = Math.min(st.chunks.length - 1, Math.round(mark.paragraph) - 1);
  } catch (e) {
    st.error = e.message;
  }
  st.loading = false;
  if (box.isConnected) draw(box, ctxOf(box));
}
const ctxOf = (box) => box._ctx;

function draw(box, ctx) {
  box._ctx = ctx;
  if (st.loading) { box.innerHTML = '<p class="empty-line" style="text-align:center;margin-top:40px">Getting the text…</p>'; return; }
  if (st.error) {
    box.innerHTML = `<p class="empty-line" style="text-align:center;margin-top:40px">${esc(st.error)}</p><button class="btn block" data-retry>Try again</button>`;
    box.querySelector('[data-retry]').addEventListener('click', () => { st.key = ''; location.hash = location.hash; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    return;
  }
  if (!st.chunks.length) { box.innerHTML = '<p class="empty-line">No text found.</p>'; return; }
  const saved = new Set((store.state.words || []).map((w) => plainHebrew(w.he)));
  const words = st.chunks[st.idx].split(' ');
  box.innerHTML = `<p class="hint" style="margin-top:14px">Double-tap a word to see what it means and save it.</p>
<div class="card chunk he" style="margin-top:10px;touch-action:manipulation" lang="he">${words.map((w, i) => `<span class="w${saved.has(plainHebrew(w)) ? ' saved' : ''}" data-w="${i}">${esc(w)} </span>`).join('')}</div>
<div class="spread" style="margin-top:12px">
<button class="btn small" data-nav="-1" ${st.idx === 0 ? 'disabled' : ''} aria-label="Earlier part">‹ Earlier</button>
<span class="cap muted">${st.idx + 1} of ${st.chunks.length}</span>
<button class="btn small" data-nav="1" ${st.idx >= st.chunks.length - 1 ? 'disabled' : ''} aria-label="Later part">Later ›</button>
</div>
<p class="hint" style="text-align:center;margin-top:16px;font-size:12px">${esc(st.attribution)}</p>`;
  box.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    st.idx = Math.max(0, Math.min(st.chunks.length - 1, st.idx + Number(b.dataset.nav)));
    draw(box, ctx);
  }));
  let last = { i: -1, t: 0 };
  box.querySelector('.chunk').addEventListener('pointerup', (e) => {
    const el = e.target.closest('.w');
    if (!el) return;
    const now = Date.now();
    if (last.i === el.dataset.w && now - last.t < 450) {
      last = { i: -1, t: 0 };
      el.classList.add('hit');
      lookup(words[Number(el.dataset.w)], ctx, () => { el.classList.remove('hit'); draw(box, ctx); });
    } else last = { i: el.dataset.w, t: now };
  });
}

function lookup(word, ctx, done) {
  const shown = word.replace(/[׃,.:;־]+$/g, '');
  openSheet(`<div class="he" style="font-size:34px;font-weight:700;text-align:center">${esc(shown)}</div>
<div id="lk" class="hint" style="text-align:center;font-size:15px">Looking it up…</div>
<label class="field"><span class="cap">What it means</span><input class="input" id="mean" autocomplete="off" placeholder="Type the meaning"></label>
<button class="btn primary block" id="save" style="margin-top:14px">Save to Words</button>
<p class="hint" style="font-size:12px;text-align:center">Meanings from Sefaria's dictionaries.</p>`, (sheet, close) => {
    const lk = sheet.querySelector('#lk');
    const inp = sheet.querySelector('#mean');
    lookupWord(shown).then((r) => {
      if (!sheet.isConnected) return;
      if (r.definition) { lk.textContent = r.definition; if (!inp.value) inp.value = r.definition; }
      else lk.textContent = 'No dictionary meaning found. Type what it means.';
    }).catch((e) => { if (sheet.isConnected) lk.textContent = e.message; });
    sheet.querySelector('#save').addEventListener('click', async () => {
      const en = inp.value.trim();
      if (!en) { inp.focus(); toast('Type a meaning first.'); return; }
      const s = ctx.mark ? sessionById(ctx.mark.sessionId) : null;
      try {
        await addWord({ he: shown, en, plain: plainHebrew(shown), tefillah: ctx.tef, section: ctx.key, sessionId: s?.id ?? null, markId: ctx.mark?.id ?? null });
        close();
        toast('Saved to Words.');
      } catch (e) { toast(e.message, 5000); }
    });
  }, done);
}
