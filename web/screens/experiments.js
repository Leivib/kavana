// Settings -> Experiments: tests for a possible audio / camera pen. Separate from the pen
// app: its own code (web/exp/), its own saved runs (localStorage kv_exp_runs), and it
// never touches the app's database or the pen.
import { esc, backBar, toast, confirmSheet } from '../ui.js';
import { guessTefillah } from '../core/sessions.js';
import { findPosition, lineText, snapWord, agrees, tally } from '../exp/match.js';
import { loadRuns, addRun, deleteRun, scoreOf, scoreText, exportRuns, saveDraft, clearDraft, recoverDraft } from '../exp/runs.js';
import { isNativeApp } from '../ble.js';
import { loadTefillah } from '../exp/text.js';
import { speechSupported, createListener } from '../exp/listen.js';
import { createCamera } from '../exp/camera.js';

export const keepOnChange = true;

const TEFS = ['Shacharis', 'Mincha', 'Maariv'];
const HOW = { loud: 'Out loud', quiet: 'Quietly' };
const KIND = { audio: 'Audio test', camera: 'Camera test', both: 'Both together' };

let opts = { tefillah: null, how: 'loud' };
let active = null; // the running test: {kind, stop()}
let lastResult = null; // the run just saved, shown at the top of the list page

const css = `<style>
.xp .steps3{margin:10px 0 0;padding:0;list-style:none;counter-reset:s}
.xp .steps3 li{counter-increment:s;display:flex;gap:10px;font-size:15px;line-height:1.45;color:var(--body);font-weight:600;padding:5px 0}
.xp .steps3 li::before{content:counter(s);width:26px;height:26px;border-radius:50%;border:1.5px solid var(--blue);color:var(--blue);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;flex-shrink:0;margin-top:1px}
.xp h2{font-size:19px;font-weight:800;margin:0}
.xp .seg3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.xp .seg3 button{min-height:48px;border-radius:12px;border:1px solid var(--border);background:var(--inset);font-weight:800;font-size:14px}
.xp .seg3 button[aria-pressed="true"],.xp .seg button[aria-pressed="true"]{background:var(--blue);border-color:var(--blue);color:#fff}
.xp .score{font-size:17px;font-weight:800;margin-top:12px}
.xp .run{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--border);font-size:14px;font-weight:600}
.xp .run .grow{flex:1;min-width:0}
.xp .bigyn{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
.xp .bigyn button{min-height:72px;border-radius:16px;font-size:20px;font-weight:800;border:1px solid var(--border)}
.xp .bigyn .yes{background:var(--green);border-color:var(--green);color:var(--on-color)}
.xp .bigyn .no{background:var(--red,var(--danger));border-color:var(--red,var(--danger));color:#fff}
.xp .hline{font-family:'Frank Ruhl Libre','Times New Roman',serif;direction:rtl;text-align:right;font-size:25px;line-height:1.65;margin-top:8px;min-height:42px}
.xp .hline .hit{background:var(--blue);color:#fff;border-radius:6px;padding:0 2px}
.xp .hline .fing{outline:3px solid var(--green);border-radius:6px}
.xp .heard{font-size:14px;color:var(--muted);direction:rtl;text-align:right;margin-top:8px;min-height:20px;font-weight:600}
.xp .status{font-size:14px;font-weight:700;color:var(--muted);margin-top:10px;min-height:20px}
.xp .vid{position:relative;width:100%;border-radius:16px;overflow:hidden;background:#000;margin-top:12px}
.xp .vid video,.xp .vid canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.xp .word{font-family:'Frank Ruhl Libre','Times New Roman',serif;font-size:44px;font-weight:700;text-align:center;direction:rtl;margin-top:6px}
.xp .badge{display:inline-block;border-radius:999px;padding:6px 12px;font-weight:800;font-size:14px}
.xp .warn{border:1.5px solid var(--orange);border-radius:14px;padding:12px 14px;font-size:14px;font-weight:700;color:var(--body);margin-top:12px;line-height:1.45}
</style>`;

export function render() {
  if (recoverDraft()) setTimeout(() => toast('Saved a test that was cut off last time.'), 300);
  return {
    html: `<div class="screen xp">${css}${backBar('Experiments', 'Tests for a possible new pen', undefined, '#/settings')}<div class="scroll"><div id="xp"></div></div></div>`,
    mount(root) {
      const box = root.querySelector('#xp');
      if (!opts.tefillah) {
        try { opts.tefillah = guessTefillah(Date.now()); } catch { const h = new Date().getHours(); opts.tefillah = h < 12 ? 'Shacharis' : h < 17 ? 'Mincha' : 'Maariv'; }
      }
      drawHome(box);
      return () => { stopActive(); };
    },
  };
}

function stopActive() {
  const a = active;
  active = null;
  try { a?.stop(); } catch (e) { console.warn(e); }
}

// ---------------------------------------------------------------- home
function runLine(r) {
  const t = tally(r.taps || []);
  const d = new Date(r.startedAt);
  const when = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const how = r.kind === 'camera' ? 'Camera' : r.kind === 'both' ? `Both, ${HOW[r.how]?.toLowerCase() || ''}` : HOW[r.how] || '';
  const fing = r.kind === 'both' && r.fingerTaps?.length ? (() => { const f = tally(r.fingerTaps); return ` · finger word right ${f.right} of ${f.n}`; })() : '';
  const extra = fing + (r.kind !== 'camera' && r.durationSec > 0 && Number.isFinite(r.noMatchSec)
    ? ` · showed some place (right or wrong) ${Math.max(0, Math.round(100 - (r.noMatchSec / r.durationSec) * 100))}% of the time` : '');
  return `<div class="run"><div class="grow"><div class="lbl sm">${esc(when)} · ${esc(how)} · ${esc(r.tefillah || '')}</div>
<div class="muted" style="font-size:13px;margin-top:2px">${t.n ? `Right ${t.right} of ${t.n} (${t.pct}%)` : 'No answers'}${esc(extra)}</div>${heardLine(r)}</div>
<button class="btn small danger" data-del="${esc(r.id)}" aria-label="Delete this run">Delete</button></div>`;
}

const PROBLEMS = {
  network: 'It lost the internet',
  'not-allowed': 'The microphone was blocked',
  'service-not-allowed': 'The microphone was blocked',
  'audio-capture': "It couldn't use the microphone",
  'language-not-supported': "Chrome can't listen in Hebrew on this phone",
};
const speechProblem = (code) => PROBLEMS[code] || 'Listening had a problem';

// What the phone heard, so a run with no place shows why: no words at all, or words it got wrong.
function heardLine(r) {
  if (r.kind === 'camera' || !('heardSample' in r)) return '';
  const err = r.speechError ? ` ${speechProblem(r.speechError)}${r.speechErrors > 1 ? ` (${r.speechErrors} times)` : ''}.` : '';
  if (!r.heardSample) return `<div class="muted" style="font-size:13px;margin-top:4px">It heard no words at all.${esc(err)}</div>`;
  return `<div class="muted" style="font-size:13px;margin-top:4px">The last words it heard:${esc(err)}</div>
<div class="heard" lang="he" style="margin-top:2px">${esc(r.heardSample)}</div>`;
}

function card(kind, steps, extra) {
  const runs = loadRuns().filter((r) => r.kind === kind).reverse();
  const needsSpeech = kind !== 'camera';
  const inApp = isNativeApp(); // the installed app has no camera or microphone permission
  const noSpeech = inApp || (needsSpeech && !speechSupported());
  return `<div class="card pad m16" style="margin-top:14px">
<h2>${KIND[kind]}</h2>
<ol class="steps3">${steps.map((s) => `<li>${s}</li>`).join('')}</ol>
${extra || ''}
${noSpeech ? `<p class="warn">${inApp ? 'Open kavana.leivib.workers.dev in Chrome to use the tests.' : 'Open this page in Chrome to use the audio test.'}</p>` : ''}
<button class="btn primary block" data-start="${kind}" style="margin-top:12px;min-height:56px;font-size:17px" ${noSpeech ? 'disabled' : ''}>Start</button>
<div class="score">${esc(scoreText(scoreOf(kind)))}</div>
${runs.length ? `<div style="margin-top:8px">${runs.slice(0, 20).map(runLine).join('')}</div>` : '<p class="hint">No saved runs yet.</p>'}
</div>`;
}

function drawHome(box) {
  const tefBtns = TEFS.map((t) => `<button data-tef="${t}" aria-pressed="${opts.tefillah === t}">${t}</button>`).join('');
  const howBtns = Object.entries(HOW).map(([k, v]) => `<button data-how="${k}" aria-pressed="${opts.how === k}">${v}</button>`).join('');
  const last = lastResult ? `<div class="card pad m16" style="margin-top:14px;border-color:var(--green)"><div class="lbl">Saved: ${esc(KIND[lastResult.kind])}</div>
<div class="score" style="margin-top:4px">${esc(scoreText(tally(lastResult.taps || [])))}</div></div>` : '';
  box.innerHTML = `${last}
<p class="hint m16" style="margin-top:14px;font-size:14px">These tests are separate from your pen and your recordings. Nothing here changes them.</p>
<div class="card pad m16" style="margin-top:10px">
<div class="lbl">Which tefillah?</div><div class="seg3" style="margin-top:8px">${tefBtns}</div>
<div class="lbl" style="margin-top:14px">How will you say it?</div><div class="seg" style="margin-top:8px">${howBtns}</div>
</div>
${card('audio', [
    'Pick the tefillah and "Out loud" or "Quietly" above, then tap Start.',
    'Daven or read from your Tehillas Hashem with the phone near you. The screen shows the part and the line it thinks you are on.',
    'Every so often, glance at it and tap Right or Wrong. Tap Stop when you finish.',
  ], '<p class="hint">Chrome sends the sound to Google to turn it into words, including voices near you.</p>')}
${card('camera', [
    'Pick the tefillah above, tap Start, and let the phone use the camera.',
    'Hold the phone over your siddur. Put your pointing finger just under a word and tap "What word is my finger on?"',
    'Tap Right or Wrong. Try as many words as you like, then tap Done.',
  ])}
${card('both', [
    'Prop the phone up so the camera sees your siddur. Pick the tefillah and how you will say it above, then tap Start.',
    'Daven with your finger under the words. The screen shows what it heard, the word under your finger, and "Both agree" when they match.',
    'Every so often, glance at it and tap Right or Wrong. Tap Stop when you finish.',
  ], '<p class="hint">Uses the microphone and the camera at the same time. Chrome sends the sound to Google to turn it into words, including voices near you.</p>')}
<div class="m16" style="margin-top:16px"><button class="btn block" data-export>Export results</button>
<p class="hint">Saves all test runs to a file so they can be studied.</p></div>`;
  lastResult = null;
  box.querySelectorAll('[data-tef]').forEach((b) => b.addEventListener('click', () => { opts.tefillah = b.dataset.tef; drawHome(box); }));
  box.querySelectorAll('[data-how]').forEach((b) => b.addEventListener('click', () => { opts.how = b.dataset.how; drawHome(box); }));
  box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (await confirmSheet('Delete this run?', 'Its Right/Wrong answers will no longer count in the score.', 'Delete', true)) { deleteRun(b.dataset.del); drawHome(box); }
  }));
  box.querySelector('[data-export]').addEventListener('click', () => {
    if (!loadRuns().length) { toast('No test runs saved yet.'); return; }
    exportRuns();
  });
  box.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.start;
    if (k === 'audio') startAudio(box, false);
    else if (k === 'camera') startCamera(box);
    else startAudio(box, true);
  }));
  box.closest('.scroll')?.scrollTo?.(0, 0);
}

// ---------------------------------------------------------------- shared bits
/** Keeps the screen on during a test; asks again after the phone comes back to this page
 *  (Chrome drops it whenever the page is hidden). Returns at once: no await, no race. */
function keepAwake() {
  let lock = null, done = false;
  const ask = () => {
    if (done || document.hidden || !navigator.wakeLock) return;
    navigator.wakeLock.request('screen').then((l) => { if (done) l.release().catch(() => {}); else lock = l; }).catch(() => {});
  };
  const onVis = () => { if (!document.hidden) ask(); };
  document.addEventListener('visibilitychange', onVis);
  ask();
  return { release() { done = true; document.removeEventListener('visibilitychange', onVis); lock?.release().catch(() => {}); lock = null; } };
}

function errorView(box, msg) {
  box.innerHTML = `<div class="card pad m16" style="margin-top:16px"><p class="warn" style="margin-top:0">${esc(msg)}</p>
<button class="btn block" data-home style="margin-top:12px">Back to the tests</button></div>`;
  box.querySelector('[data-home]').addEventListener('click', () => { stopActive(); drawHome(box); });
}

function loadingView(box, title) {
  box.innerHTML = `<div class="card pad m16" style="margin-top:16px"><h2>${esc(title)}</h2>
<p class="status" id="ld">Getting the ${esc(opts.tefillah)} text from Sefaria…</p>
<div class="progress"><div id="ldbar"></div></div>
<button class="btn block" data-cancel style="margin-top:14px">Cancel</button></div>`;
  box.querySelector('[data-cancel]').addEventListener('click', () => { stopActive(); drawHome(box); });
  return (done, total) => {
    const bar = box.querySelector('#ldbar');
    if (bar && total) bar.style.width = `${Math.round((done / total) * 100)}%`;
  };
}

function lineHtml(index, s, l, hits, finger) {
  const hs = new Set(hits || []);
  return lineText(index, s, l).map((x) => `<span class="${hs.has(x.d) ? 'hit' : ''}${x.d === finger ? ' fing' : ''}">${esc(x.text)}</span>`).join(' ');
}

// ---------------------------------------------------------------- audio (and both)
async function startAudio(box, withCamera) {
  stopActive();
  const kind = withCamera ? 'both' : 'audio';
  let cancelled = false;
  active = { kind, stop() { cancelled = true; } };
  const progress = loadingView(box, KIND[kind]);
  let index;
  try {
    index = await loadTefillah(opts.tefillah, progress);
  } catch (e) {
    if (!cancelled) errorView(box, `${e.message || e} Try again in a minute.`);
    return;
  }
  if (cancelled) return;

  const run = {
    kind, how: opts.how, tefillah: opts.tefillah, startedAt: Date.now(), durationSec: 0,
    taps: [], heardWords: 0, shows: 0, noMatchSec: 0, restarts: 0,
    ...(withCamera ? { cameraReads: 0, cameraNoHand: 0, cameraNoText: 0, cameraMsAvg: null, agreeCount: 0, bothSeenCount: 0, cameraMode: 'auto', fingerTaps: [] } : {}),
  };
  let heard = [], place = null, lastW = null, lastMatchAt = 0, matchTimer = 0, dirty = false, finger = null, camState = 'off';
  const wake = keepAwake();
  let cam = null, autoTimer = 0, reading = false;
  const msList = [];

  box.innerHTML = `${withCamera ? '<div class="m16"><div class="vid" style="height:26dvh;min-height:150px"><video playsinline muted></video><canvas></canvas></div></div>' : ''}
<div class="card pad m16" style="margin-top:12px">
<div class="spread"><div class="lbl" id="secname">Listening…</div><div class="cap muted" id="lineno"></div></div>
<div class="he muted" id="sechhe" style="font-size:17px;margin-top:2px;text-align:right"></div>
<div class="hline" id="hline" lang="he"></div>
<div class="heard" id="heard" lang="he"></div>
<div class="bigyn"><button class="yes" data-yn="1" disabled>Right</button><button class="no" data-yn="0" disabled>Wrong</button></div>
<p class="hint" id="tapcount" style="text-align:center"></p>
</div>
${withCamera ? `<div class="card pad m16" style="margin-top:10px">
<div class="spread"><div class="lbl">Under your finger</div><span id="agree"></span></div>
<div class="word" id="fword" lang="he">–</div>
<div class="hint" id="fraw" style="text-align:center"></div>
<div class="seg" style="margin-top:10px"><button data-fyn="1" disabled>Word right</button><button data-fyn="0" disabled>Word wrong</button></div>
<p class="hint" id="fcount" style="text-align:center"></p>
<button class="btn block" data-readnow style="margin-top:8px">Read my finger now</button>
</div>` : ''}
<div class="m16"><p class="status" id="st">Starting…</p>
<button class="btn block" data-stop style="margin-top:10px;min-height:56px">Stop and save</button>
<p class="hint">Chrome sends the sound to Google to turn it into words, including voices near you.</p></div>`;
  const $ = (s) => box.querySelector(s);
  const setStatus = (t) => { const el = $('#st'); if (el) el.textContent = t; };

  function show() {
    const yes = $('[data-yn="1"]'), no = $('[data-yn="0"]');
    yes.disabled = no.disabled = !place;
    if (!place) {
      $('#secname').textContent = 'Listening…';
      $('#sechhe').textContent = '';
      $('#lineno').textContent = '';
      $('#hline').innerHTML = '';
    } else {
      const sec = index.sections[place.s];
      $('#secname').textContent = sec.name;
      $('#sechhe').textContent = sec.he;
      $('#lineno').textContent = `Line ${place.l + 1} of ${sec.lines.length}`;
      $('#hline').innerHTML = lineHtml(index, place.s, place.l, place.disp, finger?.d);
    }
    $('#heard').textContent = heard.slice(-10).join(' ');
    if (withCamera) {
      $('#fword').textContent = finger ? finger.text : '–';
      $('#fraw').textContent = finger ? `Read as: ${finger.raw} · ${index.sections[finger.s].name}, line ${finger.l + 1}` : camState;
      const a = $('#agree');
      if (place && finger) {
        const ok = agrees(place, finger, 1);
        a.className = 'badge';
        a.style.cssText = ok ? 'background:var(--green);color:var(--on-color)' : 'background:var(--orange);color:var(--on-color)';
        a.textContent = ok ? 'Both agree' : "They don't agree";
      } else { a.textContent = ''; a.removeAttribute('style'); }
      box.querySelectorAll('[data-fyn]').forEach((b) => { b.disabled = !finger; });
      const ft = tally(run.fingerTaps);
      $('#fcount').textContent = ft.n ? `Finger word right ${ft.right} of ${ft.n}` : 'Is the big word the one under your finger?';
    }
    const t = tally(run.taps);
    $('#tapcount').textContent = (withCamera ? 'Right / Wrong: is the line at the top where you are? ' : 'Tap Right or Wrong whenever you glance at it. ') + (t.n ? `So far: right ${t.right} of ${t.n}.` : '');
  }

  function match() {
    matchTimer = 0;
    if (!dirty) return;
    dirty = false;
    const r = findPosition(index, heard.slice(-8), { last: lastW });
    if (r) {
      if (!place || r.s !== place.s || r.l !== place.l) run.shows++;
      place = r; lastW = r.w; lastMatchAt = Date.now();
    } else if (Date.now() - lastMatchAt > 6000) place = null; // stale: say "Listening…" again
    show();
  }

  const listener = createListener({
    onWords(list) {
      heard = list;
      if (list.length) setStatus('Hearing words. The grey line shows what it heard.');
      dirty = true;
      if (!matchTimer) matchTimer = setTimeout(match, 300);
      show();
    },
    onStatus: setStatus,
    onFatal(msg) { finish(run.taps.length > 0 || run.durationSec >= 30); errorView(box, msg); },
  });
  const tick = setInterval(() => {
    run.durationSec++;
    if (!place || Date.now() - lastMatchAt > 5000) run.noMatchSec++;
    // keep the run safe even when nothing matched (no Right/Wrong taps to save it)
    if (run.durationSec % 10 === 0) { noteHeard(); saveDraft(run); }
    // silence: don't leave an old line up to be marked Right/Wrong
    if (place && Date.now() - lastMatchAt > 8000) { place = null; show(); }
  }, 1000);

  async function readFinger() {
    if (!cam || reading) return;
    reading = true;
    run.cameraReads++;
    try {
      const r = await cam.readWord();
      if (r.ms) { msList.push(r.ms); if (msList.length > 5) msList.shift(); }
      run.cameraMsAvg = msList.length ? Math.round(msList.reduce((a, b) => a + b, 0) / msList.length) : null;
      if (r.error) {
        if (/finger/.test(r.error)) run.cameraNoHand++; else run.cameraNoText++;
        camState = r.error; finger = null;
      } else {
        const sn = snapWord(index, r.raw, { near: lastW ?? undefined });
        finger = sn ? { ...sn, raw: r.raw } : null;
        camState = sn ? '' : `Read "${r.raw}" but it isn't in this tefillah.`;
      }
    } catch (e) { camState = 'The word reader stopped. Tap the button to try again.'; }
    reading = false;
    if (active?.run === run) show();
  }
  function autoLoop() {
    if (active?.run !== run) return;
    if (run.cameraMode === 'auto' && run.cameraMsAvg && msList.length >= 3 && run.cameraMsAvg > 4000) {
      run.cameraMode = 'button';
      const w = box.querySelector('#autowarn') || Object.assign(document.createElement('p'), { id: 'autowarn', className: 'warn' });
      w.textContent = `Reading the finger word takes about ${Math.round(run.cameraMsAvg / 1000)} seconds on this phone, too slow to do it by itself. Tap "Read my finger now" instead.`;
      box.querySelector('[data-readnow]').after(w);
      return;
    }
    const t0 = Date.now();
    readFinger().then(() => { autoTimer = setTimeout(autoLoop, Math.max(200, 2000 - (Date.now() - t0))); });
  }

  function noteHeard() {
    run.heardSample = listener.lastWords.join(' ');
    run.speechError = listener.lastError;
    run.speechErrors = listener.errorCount;
  }
  let finished = false;
  function finish(save) {
    if (finished) return;
    finished = true;
    listener.stop();
    clearInterval(tick);
    clearTimeout(matchTimer);
    clearTimeout(autoTimer);
    cam?.stop();
    try { wake?.release(); } catch { /* ignore */ }
    run.restarts = listener.restarts;
    run.heardWords = listener.heardCount;
    noteHeard();
    if (active?.run === run) active = null;
    clearDraft();
    if (save) {
      if (!addRun(run)) toast("Couldn't save: the phone's storage for this page is full. Export and delete old runs.");
      lastResult = run;
    }
  }
  active = { kind, run, stop: () => finish(run.taps.length > 0 || run.durationSec >= 30) }; // leaving the page: keep runs that have answers or real time

  box.querySelectorAll('[data-yn]').forEach((b) => b.addEventListener('click', () => {
    const right = b.dataset.yn === '1';
    const sec = place ? index.sections[place.s] : null;
    const tap = { t: run.durationSec, right, section: sec?.key ?? null, line: place ? place.l + 1 : null, heardWords: heard.slice(-8) };
    if (withCamera) {
      tap.camera = finger ? { raw: finger.raw, snapped: finger.text, section: index.sections[finger.s].key, line: finger.l + 1 } : null;
      tap.agree = place && finger ? agrees(place, finger, 1) : null;
      if (tap.agree !== null) { run.bothSeenCount++; if (tap.agree) run.agreeCount++; }
    }
    run.taps.push(tap);
    saveDraft(run);
    b.animate?.([{ transform: 'scale(.96)' }, { transform: 'scale(1)' }], { duration: 160 });
    show();
  }));
  box.querySelectorAll('[data-fyn]').forEach((b) => b.addEventListener('click', () => {
    if (!finger) return;
    run.fingerTaps.push({
      t: run.durationSec, right: b.dataset.fyn === '1', raw: finger.raw, snapped: finger.text,
      section: index.sections[finger.s].key, line: finger.l + 1,
      audio: place ? { section: index.sections[place.s].key, line: place.l + 1 } : null,
      agree: place ? agrees(place, finger, 1) : null,
    });
    show();
  }));
  box.querySelector('[data-stop]').addEventListener('click', () => { finish(true); drawHome(box); });

  listener.start();
  show();

  if (withCamera) {
    box.querySelector('[data-readnow]').addEventListener('click', readFinger);
    cam = createCamera(box.querySelector('video'), box.querySelector('canvas'));
    camState = 'Getting the camera ready… this takes a minute the first time.';
    show();
    try {
      await cam.start((t) => { camState = t; if (active?.run === run) show(); });
      if (active?.run !== run) return;
      camState = 'Put your finger under the word you are saying.';
      show();
      autoLoop();
    } catch (e) {
      camState = e.message || String(e);
      if (active?.run === run) show();
    }
  }
}

// ---------------------------------------------------------------- camera
async function startCamera(box) {
  stopActive();
  let cancelled = false;
  active = { kind: 'camera', stop() { cancelled = true; } };
  const progress = loadingView(box, KIND.camera);
  let index;
  try {
    index = await loadTefillah(opts.tefillah, progress);
  } catch (e) {
    if (!cancelled) errorView(box, `${e.message || e} Try again in a minute.`);
    return;
  }
  if (cancelled) return;
  const run = { kind: 'camera', tefillah: opts.tefillah, startedAt: Date.now(), durationSec: 0, taps: [], tries: 0, noHand: 0, noText: 0 };
  let res = null, near, finished = false, busy = false;
  const wake = keepAwake();

  box.innerHTML = `<div class="m16"><div class="vid" style="height:44dvh;min-height:220px"><video playsinline muted></video><canvas></canvas></div>
<p class="status" id="st">Starting…</p>
<button class="btn primary block" data-read style="min-height:60px;font-size:17px;margin-top:8px" disabled>What word is my finger on?</button></div>
<div class="card pad m16" style="margin-top:12px">
<div class="word" id="word" lang="he">–</div>
<div class="hint" id="raw" style="text-align:center"></div>
<div class="bigyn"><button class="yes" data-yn="1" disabled>Right</button><button class="no" data-yn="0" disabled>Wrong</button></div>
<p class="hint" id="tapcount" style="text-align:center"></p>
</div>
<div class="m16"><button class="btn block" data-done style="margin-top:12px;min-height:56px">Done and save</button></div>`;
  const $ = (s) => box.querySelector(s);
  const setStatus = (t) => { const el = $('#st'); if (el) el.textContent = t; };
  const tick = setInterval(() => { run.durationSec++; }, 1000);
  const cam = createCamera($('video'), $('canvas'));

  function finish(save) {
    if (finished) return;
    finished = true;
    clearInterval(tick);
    cam.stop();
    try { wake?.release(); } catch { /* ignore */ }
    if (active?.run === run) active = null;
    clearDraft();
    if (save) {
      if (!addRun(run)) toast("Couldn't save: the phone's storage for this page is full. Export and delete old runs.");
      lastResult = run;
    }
  }
  active = { kind: 'camera', run, stop: () => finish(run.taps.length > 0 || run.durationSec >= 30) };
  const counts = () => { const t = tally(run.taps); $('#tapcount').textContent = t.n ? `So far: right ${t.right} of ${t.n}` : ''; };

  $('[data-read]').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    $('[data-read]').disabled = true;
    run.tries++;
    setStatus('Reading…');
    try {
      const r = await cam.readWord();
      if (finished) return;
      if (r.error) {
        if (/finger/.test(r.error)) run.noHand++; else run.noText++;
        res = null; setStatus(r.error);
        $('#word').textContent = '–'; $('#raw').textContent = '';
      } else {
        const sn = snapWord(index, r.raw, { near });
        res = { raw: r.raw, conf: r.conf, ms: r.ms, sn };
        if (sn) near = sn.w;
        $('#word').textContent = sn ? sn.text : r.raw;
        $('#raw').textContent = `Read as: ${r.raw}${sn ? ` · ${index.sections[sn.s].name}, line ${sn.l + 1}` : ' · not found in this tefillah'}`;
        setStatus(`Took ${(r.ms / 1000).toFixed(1)} seconds. Is that the word?`);
      }
    } catch (e) {
      setStatus('The word reader stopped. Tap the button to try again.');
    }
    busy = false;
    if (!finished) {
      $('[data-read]').disabled = false;
      box.querySelectorAll('[data-yn]').forEach((b) => { b.disabled = !res; });
    }
  });
  box.querySelectorAll('[data-yn]').forEach((b) => b.addEventListener('click', () => {
    if (!res) return;
    setTimeout(() => saveDraft(run), 0);
    run.taps.push({
      t: run.durationSec, right: b.dataset.yn === '1', raw: res.raw, ocrConf: res.conf, ocrMs: res.ms,
      snapped: res.sn?.text ?? null, section: res.sn ? index.sections[res.sn.s].key : null, line: res.sn ? res.sn.l + 1 : null,
    });
    res = null;
    box.querySelectorAll('[data-yn]').forEach((x) => { x.disabled = true; });
    counts();
  }));
  $('[data-done]').addEventListener('click', () => { finish(true); drawHome(box); });

  try {
    await cam.start(setStatus);
    if (finished) return;
    setStatus('Put your pointing finger just under a word, then tap the button.');
    $('[data-read]').disabled = false;
  } catch (e) {
    if (!finished) { finish(false); errorView(box, e.message || String(e)); }
  }
}
