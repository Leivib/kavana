/* Kavana feature extractor + auto start/stop.
 *
 * THIS FILE RUNS ON THE PEN (Espruino) AND IN NODE/BROWSER.
 * Keep it ES5: var, function, no arrows, no classes, no template strings,
 * no destructuring, no let/const. tools/build.mjs wraps it for ESM use.
 *
 * It only MEASURES. It turns raw motion samples into:
 *   - one small summary per second (how much the pen moved, the biggest jolt,
 *     which way it swept, whether it was still)
 *   - "candidate" events found with deliberately loose gates:
 *       kind 1 = sharp spike (maybe a tap)
 *       kind 2 = fast sweep in the + direction (maybe a line return)
 *       kind 5 = fast sweep in the - direction (maybe a line return)
 * The strict rules (which spikes are a double tap, which sweeps are real
 * line returns) live in core/detect.js and are tuned on real recordings.
 */

/* Log-scale byte encoding: 0..254, about 4.4% per step. */
function KVenc(v) {
  if (!(v > 0)) return 0;
  var b = Math.round(16 * Math.log(1 + v) / Math.LN2);
  return b > 254 ? 254 : b;
}
function KVdec(b) { return Math.pow(2, b / 16) - 1; }

/* Default MEASURING gates. These are loose on purpose (they decide what is
 * worth writing down, not what counts). Units are raw sensor units:
 * jerk = |change in accel| summed over x,y,z between samples,
 * sweep = gyro rate along the line axis. Calibration replaces them. */
var KV_FEATURE_DEFAULTS = {
  hz: 26,            /* recording sample rate */
  spikeGate: 1200,   /* jerk worth recording as a possible tap. Kept low on purpose: what the pen
                        does not record is gone for good; the pen keeps the strongest per minute */
  stillJerk: 160,    /* mean jerk per second below this = still */
  stillGyro: 350,    /* mean |gyro| per second below this = still */
  sweepGate: 2500,   /* gyro speed that is worth recording as a possible return */
  sweepDir: 600,     /* net sweep per second to call a direction */
  axis: null,        /* [x,y,z] unit gyro axis from calibration; null = automatic */
  alongHalfLife: 4   /* seconds: how fast the "moved along a line" memory fades */
};

function KVFeatures(opts) {
  var p = {};
  var k;
  for (k in KV_FEATURE_DEFAULTS) p[k] = KV_FEATURE_DEFAULTS[k];
  if (opts) for (k in opts) if (opts[k] !== undefined) p[k] = opts[k];

  var self = { onSecond: null, onEvent: null, p: p };
  var t0 = null;               /* time of first sample (seconds) */
  var px = null, py = 0, pz = 0;
  var dt = 1 / p.hz;
  var decay = Math.pow(0.5, dt / p.alongHalfLife);
  /* pre-stillness ring buffer: the last ~0.4 s of jerk values */
  var ringN = Math.max(4, Math.round(0.4 * p.hz));
  var ring = new Float32Array(ringN), ringI = 0, ringFill = 0;
  /* spike burst state */
  var inSpike = false, spikePeak = 0, spikeT = 0, spikePre = 0;
  /* sweep burst state */
  var inSweep = 0, sweepPeak = 0, sweepT = 0, sweepAlong = 0;
  var accPos = 0, accNeg = 0;  /* slow motion memory in each direction */
  /* automatic axis: slow running variance of each gyro axis */
  var vx = 1, vy = 1, vz = 1, autoAxis = 2;
  /* per-second accumulators */
  var secIdx = 0, sN = 0, sJerk = 0, sPeak = 0, sGyro = 0, sSweep = 0;
  var sSpike = false, sBtn = false, sGyroOn = false;

  function emit(kind, t, a, b) {
    if (self.onEvent) self.onEvent({ kind: kind, t: t, a: a, b: b });
  }

  function closeSecond() {
    if (sN === 0) return;
    var mj = sJerk / sN, mg = sGyro / sN;
    var still = mj < p.stillJerk && (!sGyroOn || mg < p.stillGyro);
    var dir = 0;
    if (sGyroOn) {
      if (sSweep > p.sweepDir) dir = 1; else if (sSweep < -p.sweepDir) dir = 2;
    }
    var axisCode = p.axis ? 3 : autoAxis;
    var flags = (still ? 1 : 0) | (sSpike ? 2 : 0) | (sBtn ? 4 : 0) | (dir << 3) |
      (sGyroOn ? 32 : 0) | (axisCode << 6);
    if (self.onSecond) self.onSecond({ i: secIdx, e: KVenc(mj), pk: KVenc(sPeak), f: flags, still: still });
    sN = 0; sJerk = 0; sPeak = 0; sGyro = 0; sSweep = 0; sSpike = false; sBtn = false; sGyroOn = false;
  }

  /* t in seconds; accel raw; gyro raw (pass undefined if the gyro is off) */
  self.push = function (t, ax, ay, az, gx, gy, gz) {
    if (t0 === null) t0 = t;
    var rel = t - t0;
    var si = Math.floor(rel);
    if (si - secIdx > 5) { closeSecond(); secIdx = si; } /* clock jumped: don't loop over it */
    while (si > secIdx) { closeSecond(); secIdx++; }
    if (px === null) { px = ax; py = ay; pz = az; return; }
    var j = Math.abs(ax - px) + Math.abs(ay - py) + Math.abs(az - pz);
    px = ax; py = ay; pz = az;

    /* ---- spike candidates (possible taps) ---- */
    if (j >= p.spikeGate) {
      if (!inSpike) {
        inSpike = true; spikePeak = j; spikeT = rel;
        var s = 0; for (var r = 0; r < ringFill; r++) s += ring[r];
        spikePre = ringFill ? s / ringFill : 0;
      } else if (j > spikePeak) spikePeak = j;
    } else if (inSpike) {
      inSpike = false; sSpike = true;
      emit(1, spikeT, KVenc(spikePeak), KVenc(spikePre));
    }
    if (!inSpike) { ring[ringI] = j; ringI = (ringI + 1) % ringN; if (ringFill < ringN) ringFill++; }

    /* ---- sweep candidates (possible line returns) ---- */
    var g = 0, gm = 0, gyroOn = gx !== undefined && gx !== null;
    if (gyroOn) {
      sGyroOn = true;
      gm = Math.abs(gx) + Math.abs(gy) + Math.abs(gz);
      if (p.axis) {
        g = gx * p.axis[0] + gy * p.axis[1] + gz * p.axis[2];
      } else {
        /* follow the axis that moves most, slowly (about a minute) */
        var a = 1 / (60 * p.hz);
        vx += a * (gx * gx - vx); vy += a * (gy * gy - vy); vz += a * (gz * gz - vz);
        if (!inSweep) autoAxis = (vx >= vy && vx >= vz) ? 0 : (vy >= vz ? 1 : 2);
        g = autoAxis === 0 ? gx : (autoAxis === 1 ? gy : gz);
      }
      sSweep += g * dt;
      var ag = Math.abs(g);
      if (!inSweep && ag >= p.sweepGate) {
        inSweep = g > 0 ? 1 : -1; sweepPeak = ag; sweepT = rel;
        sweepAlong = g > 0 ? accNeg : accPos; /* moved the other way before? */
      } else if (inSweep) {
        if (inSweep * g > sweepPeak) sweepPeak = inSweep * g;
        if (inSweep * g < p.sweepGate * 0.5) {
          emit(inSweep > 0 ? 2 : 5, sweepT, KVenc(sweepPeak), KVenc(sweepAlong));
          if (inSweep > 0) accNeg = 0; else accPos = 0;
          inSweep = 0;
        }
      }
      if (!inSweep && ag < p.sweepGate) {
        accPos *= decay; accNeg *= decay;
        if (g > 0) accPos += g * dt; else accNeg -= g * dt;
      }
    }

    sN++; sJerk += j; if (j > sPeak) sPeak = j; sGyro += gm;
  };

  /* button tap while recording (logged as a flag and as event kind 4) */
  self.button = function (t, kind) {
    if (t0 === null) return;
    sBtn = true;
    emit(kind || 4, t - t0, 0, 0);
  };

  self.finish = function () {
    if (inSpike) { inSpike = false; sSpike = true; emit(1, spikeT, KVenc(spikePeak), KVenc(spikePre)); }
    if (inSweep) { emit(inSweep > 0 ? 2 : 5, sweepT, KVenc(sweepPeak), KVenc(sweepAlong)); inSweep = 0; }
    closeSecond(); secIdx++;
  };
  return self;
}

/* ---------------------------------------------------------------------------
 * Auto start / stop. Pure logic so it can be tested in Node.
 *  idle(t, ax,ay,az)  -> called at the slow idle rate (1.6 Hz).
 *                        returns {start: firstMoveTime} once there has been
 *                        steady motion for startSec seconds.
 *  second(t, still)   -> called once a second while recording.
 *                        returns {stop: lastMoveTime} after stopSec still.
 * ------------------------------------------------------------------------- */
var KV_AUTO_DEFAULTS = {
  idleMove: 120,     /* accel change between idle samples that counts as moving */
  startSec: 20,      /* steady motion this long starts a recording */
  startFrac: 0.7,    /* share of idle samples in that window that must be moving */
  stopSec: 300,      /* still this long stops it (end = last movement) */
  posture: null,     /* [x,y,z] unit gravity while pointing (from calibration) */
  postureCos: 0.75   /* how close to that posture counts (cos of angle) */
};

function KVAuto(opts) {
  var p = {};
  var k;
  for (k in KV_AUTO_DEFAULTS) p[k] = KV_AUTO_DEFAULTS[k];
  if (opts) for (k in opts) if (opts[k] !== undefined) p[k] = opts[k];
  var self = { p: p };
  var hist = [];   /* [t, moving] for the idle window */
  var lx = null, ly = 0, lz = 0;
  var lastMove = 0;

  function postureOk(ax, ay, az) {
    if (!p.posture) return true;
    var m = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
    return (ax * p.posture[0] + ay * p.posture[1] + az * p.posture[2]) / m >= p.postureCos;
  }

  self.reset = function () { hist = []; lx = null; };

  self.idle = function (t, ax, ay, az) {
    if (lx === null) { lx = ax; ly = ay; lz = az; return null; }
    var j = Math.abs(ax - lx) + Math.abs(ay - ly) + Math.abs(az - lz);
    lx = ax; ly = ay; lz = az;
    var moving = j >= p.idleMove && postureOk(ax, ay, az);
    hist.push([t, moving]);
    while (hist.length && hist[0][0] < t - p.startSec) hist.shift();
    if (!moving || hist.length < 4) return null;
    if (t - hist[0][0] < p.startSec * 0.9) return null;
    var n = 0, first = null;
    for (var i = 0; i < hist.length; i++) if (hist[i][1]) { n++; if (first === null) first = hist[i][0]; }
    if (n / hist.length >= p.startFrac) {
      hist = [];
      lastMove = t;
      return { start: first };
    }
    return null;
  };

  self.started = function (t) { lastMove = t; };

  self.second = function (t, still) {
    if (!still) lastMove = t;
    if (t - lastMove >= p.stopSec) return { stop: lastMove };
    return null;
  };

  self.lastMove = function () { return lastMove; };
  return self;
}
