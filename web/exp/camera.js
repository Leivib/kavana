// Experiments only: the back camera, a fingertip finder (MediaPipe) and a Hebrew word
// reader (Tesseract). Both are downloaded only when a camera test starts.

const MP_VER = '1.5.0'; // pinned: the version checked on 2026-12-21
const MP_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}/vision_bundle.mjs`;
const MP_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}/wasm`;
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
// pinned to one exact version, and the browser checks the file is exactly that one
const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const TESS_SRI = 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F';

let tessScript = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tessScript ||= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = TESS_URL;
    s.integrity = TESS_SRI;
    s.crossOrigin = 'anonymous';
    s.onload = () => ok(window.Tesseract);
    s.onerror = () => { tessScript = null; fail(new Error("Couldn't download the word reader. Are you online?")); };
    document.head.appendChild(s);
  });
  return tessScript;
}

let handerP = null;
async function loadHands() {
  handerP ||= (async () => {
    const { FilesetResolver, HandLandmarker } = await import(MP_URL);
    const files = await FilesetResolver.forVisionTasks(MP_WASM);
    const opts = (delegate) => ({ baseOptions: { modelAssetPath: HAND_MODEL, delegate }, runningMode: 'VIDEO', numHands: 1 });
    try { return await HandLandmarker.createFromOptions(files, opts('GPU')); }
    catch { return await HandLandmarker.createFromOptions(files, opts('CPU')); }
  })().catch((e) => { handerP = null; console.warn(e); throw new Error("Couldn't download the finger finder. Are you online?"); });
  return handerP;
}

let workerP = null;
async function loadOcr() {
  workerP ||= (async () => {
    const T = await loadTesseract();
    return T.createWorker('heb');
  })().catch((e) => { workerP = null; throw new Error(e.message || "Couldn't download the Hebrew reader."); });
  return workerP;
}

/**
 * video: <video>, overlay: <canvas> on top of it.
 * -> {start(onStatus), readWord(), tip, stop()}
 */
export function createCamera(video, overlay) {
  let stream = null, hands = null, raf = 0, stopped = false, lastT = 0;
  const cam = { tip: null, tipAt: 0 };

  function draw() {
    const ctx = overlay.getContext('2d');
    const w = overlay.clientWidth, h = overlay.clientHeight;
    if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; }
    ctx.clearRect(0, 0, w, h);
    if (!cam.tip || Date.now() - cam.tipAt > 600) return;
    // video is shown with object-fit: cover; map video pixels to screen
    const vw = video.videoWidth, vh = video.videoHeight;
    const sc = Math.max(w / vw, h / vh);
    const x = (cam.tip.x - vw / 2) * sc + w / 2, y = (cam.tip.y - vh / 2) * sc + h / 2;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.fillStyle = '#3EA2EE';
    ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // the band we read
    const bw = vw * 0.45 * sc, top = y - vh * 0.12 * sc, bot = y + vh * 0.03 * sc;
    ctx.setLineDash([6, 6]); ctx.strokeStyle = 'rgba(62,162,238,.9)'; ctx.lineWidth = 2;
    ctx.strokeRect(x - bw / 2, top, bw, bot - top); ctx.setLineDash([]);
  }

  function loop() {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    if (!hands || video.readyState < 2 || now - lastT < 90) { draw(); return; }
    lastT = now;
    try {
      const r = hands.detectForVideo(video, now);
      const lm = r?.landmarks?.[0]?.[8];
      if (lm) { cam.tip = { x: lm.x * video.videoWidth, y: lm.y * video.videoHeight }; cam.tipAt = Date.now(); }
    } catch { /* a dropped frame */ }
    draw();
  }

  cam.start = async (onStatus) => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access. Open this page in Chrome.');
    onStatus('Turning on the camera…');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    } catch (e) {
      if (e.name === 'NotAllowedError') throw new Error('The camera is blocked. Tap the lock icon next to the web address, allow the camera, and try again.');
      if (e.name === 'NotFoundError') throw new Error('No camera found on this phone.');
      throw new Error("The camera didn't start. Close other apps that use the camera and try again.");
    }
    if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
    video.srcObject = stream;
    await video.play().catch(() => {});
    onStatus('Getting the camera ready… this takes a minute the first time.');
    [hands] = await Promise.all([loadHands(), loadOcr()]);
    if (stopped) return;
    onStatus('');
    loop();
  };

  /** -> {raw, conf, ms} or {error} in plain words. */
  cam.readWord = async () => {
    if (!cam.tip || Date.now() - cam.tipAt > 1500) return { error: "I can't see your finger. Put your pointing finger on the word, with your hand in the picture." };
    const t0 = performance.now();
    const vw = video.videoWidth, vh = video.videoHeight;
    const tip = cam.tip;
    // One band covering the word just above the tip and the word around it.
    const bw = Math.round(vw * 0.45), top = Math.max(0, Math.round(tip.y - vh * 0.12)), bot = Math.min(vh, Math.round(tip.y + vh * 0.03));
    const x0 = Math.max(0, Math.round(tip.x - bw / 2)), x1 = Math.min(vw, x0 + bw);
    const scale = 2;
    const c = document.createElement('canvas');
    c.width = (x1 - x0) * scale; c.height = (bot - top) * scale;
    if (c.width < 20 || c.height < 20) return { error: 'Your finger is too close to the edge of the picture.' };
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.filter = 'grayscale(1) contrast(1.6)';
    ctx.drawImage(video, x0, top, x1 - x0, bot - top, 0, 0, c.width, c.height);
    const worker = await loadOcr();
    const { data } = await worker.recognize(c);
    const tx = (tip.x - x0) * scale, ty = (tip.y - top) * scale;
    let best = null;
    for (const w of data.words || []) {
      // no confidence cut-off: on pointed (vowelized) text Tesseract is often right at
      // "confidence 0", and snapping to the siddur text fixes small misreads
      if (!/[א-ת]{2,}/.test(w.text)) continue;
      const b = w.bbox;
      const dx = tx < b.x0 ? b.x0 - tx : tx > b.x1 ? tx - b.x1 : 0;
      // the finger covers what is below it, so a word mostly below the tip counts less
      const dy = ty < b.y0 ? (b.y0 - ty) * 2 : ty > b.y1 ? ty - b.y1 : 0;
      const d = dx + dy;
      if (!best || d < best.d) best = { d, raw: w.text, conf: Math.round(w.confidence) };
    }
    const ms = Math.round(performance.now() - t0);
    if (!best) return { error: "I couldn't read any Hebrew near your finger. Hold the phone steady, with good light, a bit closer.", ms };
    return { raw: best.raw, conf: best.conf, ms };
  };

  cam.stop = () => {
    stopped = true;
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    try { video.srcObject = null; } catch { /* ignore */ }
  };
  return cam;
}
