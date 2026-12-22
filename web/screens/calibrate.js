// "Calibrate pen": three short guided steps while the pen streams raw motion
// (KV.raw(1)), then core/calibrate.js turns them into personal thresholds.
import { store, saveSettings } from '../store.js';
import { startRaw, stopRaw, RawClock, penCfg } from '../pen.js';
import * as core from '../core.js';
import { esc, backBar, toast } from '../ui.js';

export const keepOnChange = true;

const STEPS = [
  { key: 'intro' },
  { key: 'lines', title: 'Point along 10 lines', text: 'Daven normally for 10 lines: move the pen along each line, then back to the start of the next one.', count: 'Line returns felt', goal: 10 },
  { key: 'still', title: 'Hold still 5 seconds', text: 'Rest the pen on the page and keep it still.', seconds: 5 },
  { key: 'taps', title: 'Double tap twice', text: 'Tap the pen tip on the page twice quickly, like a mark. Wait a second, then do it again.', count: 'Taps felt', goal: 4 },
  { key: 'result' },
];

let S = null;

function fresh() {
  return { step: 0, samples: [], phases: {}, clock: new RawClock(), t: 0, lines: [0, 0], taps: 0, feat: null, result: null, error: '', timer: 0 };
}

export function render() {
  if (!S) S = fresh();
  return {
    html: `<div class="screen">${backBar('Calibrate pen', '', undefined, '#/settings')}<div class="scroll"><div class="m16" id="cal"></div></div></div>`,
    mount(root) {
      const box = root.querySelector('#cal');
      draw(box);
      return () => { clearInterval(S?.timer); if (S && S.step > 0 && S.step < 4) { stopRaw().catch(() => {}); S = fresh(); } };
    },
  };
}

function stepDots() {
  return `<div class="stepdots" style="margin-top:14px">${[1, 2, 3].map((i) => `<i class="${S.step === i ? 'on' : ''}"></i>`).join('')}</div>`;
}

function draw(box) {
  const st = STEPS[S.step];
  if (st.key === 'intro') {
    box.innerHTML = `<div class="card pad" style="margin-top:14px">
<h2 style="font-size:20px;margin:0">Teach the app how you hold the pen</h2>
<p class="hint" style="font-size:15px">Three short steps, about a minute in all. Open your siddur and keep the phone next to it.</p>
<ol style="margin:10px 0 0;padding-left:20px;line-height:1.8;font-weight:700;color:var(--body)"><li>Point along 10 lines</li><li>Hold still 5 seconds</li><li>Double tap twice</li></ol>
${S.error ? `<p class="hint" style="color:var(--orange)">${esc(S.error)}</p>` : ''}
</div>
<button class="btn primary block" id="go" style="margin-top:14px">Start</button>`;
    box.querySelector('#go').addEventListener('click', () => begin(box));
    return;
  }
  if (st.key === 'result') { drawResult(box); return; }
  const live = st.key === 'lines' ? Math.max(S.lines[0], S.lines[1]) : st.key === 'taps' ? S.taps : null;
  box.innerHTML = `${stepDots()}
<div class="card pad" style="margin-top:12px;text-align:center">
<div class="cap muted">Step ${S.step} of 3</div>
<h2 style="font-size:22px;margin:8px 0 0">${st.title}</h2>
<p class="hint" style="font-size:15px">${st.text}</p>
${st.seconds ? `<div class="counter" id="cd" style="margin:18px 0 6px">${st.seconds}</div><div class="cap muted">seconds</div>`
    : `<div class="counter" id="ct" style="margin:18px 0 6px">${S.feat ? live : '·'}</div><div class="cap muted">${S.feat ? `${st.count} (aim for ${st.goal})` : 'Recording'}</div>`}
</div>
${st.seconds ? '' : `<button class="btn primary block" id="done" style="margin-top:14px">${st.key === 'lines' ? "I've done 10 lines" : "I've tapped twice"}</button>`}
<button class="btn block" id="cancel" style="margin-top:10px">Cancel</button>`;
  box.querySelector('#cancel').addEventListener('click', () => { clearInterval(S.timer); stopRaw().catch(() => {}); S = fresh(); draw(box); });
  box.querySelector('#done')?.addEventListener('click', () => next(box));
  if (st.seconds) {
    let left = st.seconds;
    clearInterval(S.timer);
    S.timer = setInterval(() => {
      left--;
      const el = box.querySelector('#cd');
      if (el) el.textContent = String(Math.max(0, left));
      if (left <= 0) { clearInterval(S.timer); next(box); }
    }, 1000);
  }
}

function updateLive(box) {
  const el = box.querySelector('#ct');
  if (!el || !S.feat) return;
  const st = STEPS[S.step];
  el.textContent = String(st.key === 'lines' ? Math.max(S.lines[0], S.lines[1]) : st.key === 'taps' ? S.taps : '');
}

async function begin(box) {
  S = fresh();
  if (store.demo) {
    S.demo = true;
    S.step = 1;
    S.phases.lines = [0];
    draw(box);
    S.timer = setInterval(() => { if (S.step === 1 && S.lines[0] < 10) { S.lines[0]++; updateLive(box); } if (S.step === 3 && S.taps < 4) { S.taps++; updateLive(box); } }, 900);
    S.feat = true;
    return;
  }
  const KVFeatures = await core.loadFeatures();
  if (KVFeatures) {
    try {
      S.feat = KVFeatures({ spikeGate: 400, sweepGate: 800 });
      S.feat.onEvent = (ev) => {
        if (S.step === 1 && ev.kind === 2) S.lines[0]++;
        if (S.step === 1 && ev.kind === 5) S.lines[1]++;
        if (S.step === 3 && ev.kind === 1) S.taps++;
        updateLive(box);
      };
    } catch (e) { console.warn(e); S.feat = null; }
  }
  try {
    await startRaw((groups) => {
      for (const g of groups) {
        const t = S.clock.sec(g[0]);
        S.t = t;
        S.samples.push([t, g[1], g[2], g[3], g[4], g[5], g[6]]);
        try { S.feat?.push(t, g[1], g[2], g[3], g[4], g[5], g[6]); } catch { /* live count only */ }
      }
    });
  } catch (e) {
    S.error = e.message;
    draw(box);
    return;
  }
  S.step = 1;
  S.phases.lines = [S.t];
  draw(box);
}

async function next(box) {
  const key = STEPS[S.step].key;
  S.phases[key] = [S.phases[key]?.[0] ?? S.t, S.t + 0.001];
  S.step++;
  const nk = STEPS[S.step].key;
  if (nk !== 'result') { S.phases[nk] = [S.t]; draw(box); return; }
  clearInterval(S.timer);
  if (S.demo) {
    S.result = { ok: true, demo: true, plain: ['Sample week is on: no pen was used, so there are no real numbers to show.'] };
    draw(box);
    return;
  }
  await stopRaw().catch(() => {});
  try {
    S.result = core.calibrate(S.samples, S.phases);
  } catch (e) {
    S.result = { ok: false, problems: [e.message] };
  }
  draw(box);
}

function drawResult(box) {
  const r = S.result || { ok: false, problems: ['Nothing was recorded.'] };
  if (!r.ok) {
    box.innerHTML = `<div class="card pad" style="margin-top:14px"><h2 style="font-size:20px;margin:0">Not enough was recorded</h2><p style="font-size:15px;line-height:1.45;color:var(--body);margin:10px 0 0">Your pen keeps its starting settings, which work for recording. You can calibrate again any time.</p>
${(r.problems || []).map((p) => `<p style="font-size:15px;line-height:1.45;color:var(--body);margin:10px 0 0">${esc(p)}</p>`).join('')}</div>
<button class="btn primary block" id="leave" style="margin-top:14px">Done</button>
<button class="btn block" id="again" style="margin-top:10px">Do it again</button>`;
    box.querySelector('#again').addEventListener('click', () => { S = fresh(); draw(box); });
    box.querySelector('#leave').addEventListener('click', () => { S = fresh(); location.hash = '#/settings'; });
    return;
  }
  box.innerHTML = `<div class="card pad" style="margin-top:14px"><h2 style="font-size:20px;margin:0">Your personal settings</h2>
${(r.plain || []).map((p) => `<p style="font-size:15px;line-height:1.45;color:var(--body);margin:10px 0 0">${esc(p)}</p>`).join('')}
${(r.notes || []).map((p) => `<p style="font-size:14px;line-height:1.45;color:var(--muted);margin:10px 0 0">${esc(p)}</p>`).join('')}</div>
<button class="btn primary block" id="save" style="margin-top:14px" ${r.demo ? 'disabled' : ''}>Save to pen and app</button>
<button class="btn block" id="again" style="margin-top:10px">Do it again</button>`;
  box.querySelector('#again').addEventListener('click', () => { S = fresh(); draw(box); });
  box.querySelector('#save').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      if (r.pen) await penCfg(r.pen);
      await saveSettings({ params: r.params, calibration: { atMs: Date.now(), seen: r.seen || null } });
      toast('Saved. New recordings use your settings.');
      S = fresh();
      location.hash = '#/settings';
    } catch (err) {
      toast(err.message, 6000);
      e.target.disabled = false;
    }
  });
}
