/* Kavana pen firmware for Puck.js v2.1 (Espruino).
 * tools/build.mjs puts core/features.js in front of this file, minifies the
 * result and the app writes it to the pen's ".boot0" file, so it runs on every
 * power-up (including after a battery change).
 *
 * Plain-English summary:
 *  - Idle: checks for motion 1.6 times a second (very low power).
 *  - About 20 s of steady pointing -> starts recording (green: 1 s on + 3 blinks).
 *  - Recording: 26 samples a second, writes a 3-byte summary per second plus
 *    "candidate" events into flash, flushed at least every 30 s.
 *  - 5 minutes still -> stops; the end time is the last movement (red signal).
 *  - Button: hold 1 s = start/stop. Quick tap = status (blue = recording,
 *    red = not). No other lights.
 */
var KV_FW = "1.0.1";
var S = require("Storage");
var CFG = {
  gyro: 1,       /* use the gyro while recording (better line returns, more power) */
  sum: 5,        /* seconds per summary record; 1 = data-logging mode (tuning) */
  loose: 0,      /* 1 = data-logging/tuning mode: lower gates, more candidates */
  longMs: 1000   /* button hold time for start/stop */
};
(function () {
  var c = S.readJSON("kvcfg", 1) || {};
  for (var k in c) CFG[k] = c[k];
})();
var BOOT = S.readJSON("kvboot", 1) || { n: 0, sid: 0 };
/* note: every Storage write below is wrapped in try, so a full pen can never crash the code */
BOOT.n++;
/* if kvboot was ever lost, never reuse the id of a recording still on the pen */
S.list(/^kvm/).forEach(function (f) {
  var v = parseInt(f.substr(3), 36);
  if (v > BOOT.sid) BOOT.sid = v;
});
try { S.writeJSON("kvboot", BOOT); } catch (e) { }

var REC = null;      /* current recording */
var FEAT = null;     /* KVFeatures while recording */
var AUTO = KVAuto(CFG.auto);
var RAW = 0;         /* calibration streaming on/off */
var RAWBUF = [];
var CHUNK = 2048;

function featOpts() {
  var o = {};
  for (var k in CFG.feat || {}) o[k] = CFG.feat[k];
  if (CFG.loose) {
    o.spikeGate = (o.spikeGate || KV_FEATURE_DEFAULTS.spikeGate) * 0.6;
    o.sweepGate = (o.sweepGate || KV_FEATURE_DEFAULTS.sweepGate) * 0.6;
  }
  return o;
}

/* ---------- lights ---------- */
function signal(led) {
  led.write(1);
  setTimeout(function () {
    led.write(0);
    var n = 0;
    var iv = setInterval(function () {
      digitalPulse(led, 1, 80);
      if (++n >= 3) clearInterval(iv);
    }, 250);
  }, 1000);
}

/* ---------- writing records ---------- */
/* secs = how many seconds this record covers (for the chunk time markers) */
function recWrite(bytes, secs) {
  if (!REC || REC.full) return;
  for (var i = 0; i < bytes.length; i++) REC.buf.push(bytes[i]);
  if (secs) { REC.secs += secs; REC.bufSecs += secs; }
  if (REC.buf.length >= 96) flush();
}

function flush() {
  if (!REC || !REC.buf.length || REC.full) return;
  if (!REC.low && S.getFree() < LOW_FREE) REC.low = 1;
  var data = REC.buf;
  var startSec = REC.secs - REC.bufSecs; /* seconds before this data begins */
  REC.buf = [];
  REC.bufSecs = 0;
  if (REC.off + data.length > CHUNK || REC.n < 0) {
    /* start a new chunk; it begins with a time marker */
    if (S.getFree() < CHUNK + 600) {
      /* never compact while running: it moves flash that our own code lives in.
         The phone tidies up (KV.tidy) after a sync instead. */
      REC.full = 1; return;
    }
    REC.n++;
    var head = [4, startSec & 255, (startSec >> 8) & 255, (startSec >> 16) & 255, (startSec >> 24) & 255];
    data = head.concat(data);
    try { S.write("kvd" + REC.sid + "_" + REC.n, E.toString(data), 0, CHUNK); }
    catch (e) { REC.full = 1; return; }
    REC.off = data.length;
  } else {
    try { S.write("kvd" + REC.sid + "_" + REC.n, E.toString(data), REC.off); }
    catch (e) { REC.full = 1; return; }
    REC.off += data.length;
  }
}

function writeStillRun() {
  if (REC && REC.still > 0) {
    var n = REC.still;
    while (n > 0) {
      var m = n > 65535 ? 65535 : n;
      recWrite([2, m & 255, m >> 8], m);
      n -= m;
    }
    REC.still = 0;
  }
}

/* Summary records: one per CFG.sum seconds (1 = data-logging mode).
 * byte0 = 0x80 | still | spike<<1 | btn<<2 | dir<<3 | axis<<5, then energy, peak. */
function summaryByte(f) {
  return 0x80 | (f & 1) | (f & 2) | (f & 4) | (((f >> 3) & 3) << 3) | (((f >> 6) & 3) << 5);
}
function onSecond(r) {
  if (!REC || REC.stopping) return;
  capRoll(r.i); /* end of a minute: write that minute's strongest possible taps */
  var G = REC.g;
  if (!G.n) { G.e = 0; G.pk = 0; G.f = r.f; G.still = 1; }
  G.n++;
  G.e += KVdec(r.e);
  if (r.pk > G.pk) G.pk = r.pk;
  G.f |= (r.f & 6);
  if ((r.f >> 3) & 3) G.f = (G.f & ~24) | (r.f & 24);
  G.f = (G.f & ~192) | (r.f & 192);
  if (!r.still) G.still = 0;
  if (G.n >= REC.sum) {
    G.f = (G.f & ~1) | G.still;
    if (G.still && !(G.f & 6)) REC.still += G.n;
    else { writeStillRun(); recWrite([summaryByte(G.f), KVenc(G.e / G.n), G.pk], G.n); }
    G.n = 0;
  }
  if (!r.still) REC.last = getTime();
  var a = AUTO.second(getTime(), r.still);
  if (a) {
    /* stop outside this callback: stopping finishes the last second, which
       would call back into here (this crashed the earlier design) */
    REC.stopping = 1;
    setTimeout(function () { stopRec("auto", a.stop); }, 0);
  }
}

/* events: 0x10|kind, centiseconds since start (mod 65536, 2 bytes), a, b */
/* Hard caps per minute (lesson from the old app, whose false events filled the
   pen in minutes): at most CAPS[kind group] candidate events are stored per minute;
   the rest are only counted, and the count is stored once as a kind-6 event. */
/* a double tap is 2 spikes; a real line return is at most one per 1.5 s (40 a minute) */
var CAPS = { spike: 20, sweep: 40, btn: 10 };
var LOW_FREE = 6000; /* below this, keep only the essentials (no candidate events) */
function capGroup(kind) { return kind === 1 ? "spike" : (kind === 2 || kind === 5) ? "sweep" : "btn"; }
/* Possible taps are kept per minute as the STRONGEST 20, not the first 20: real pointing
   fills 20 slots within seconds (real pen 2026-12-21), and a deliberate tap is usually
   sharper than pointing, so it now survives a busy minute. Written when the minute ends. */
function flushSpikes() {
  if (!REC.spk || !REC.spk.length) return;
  REC.spk.sort(function (x, y) { return x.cs - y.cs; });
  writeStillRun();
  for (var i = 0; i < REC.spk.length; i++) {
    var e = REC.spk[i];
    recWrite([0x11, e.cs & 255, e.cs >> 8, e.a, e.b]);
  }
  REC.spk = [];
}
function capRoll(tSec) {
  var w = Math.floor(tSec / 60);
  if (w <= REC.capW) return; /* a late-reported event from the last minute counts in this one */
  flushSpikes();
  /* byte A: line sweeps / buttons that did not fit (a real loss); byte B: weaker jolts
     dropped by design (only the strongest 20 a minute are kept) */
  if (REC.capOver > 0 || REC.spkOver > 0) {
    var ct = Math.round((REC.capW * 60 + 59) * 100) & 0xffff;
    recWrite([0x16, ct & 255, ct >> 8, REC.capOver > 254 ? 254 : REC.capOver, REC.spkOver > 254 ? 254 : REC.spkOver]);
  }
  REC.capW = w; REC.capN = { spike: 0, sweep: 0, btn: 0 }; REC.capOver = 0; REC.spkOver = 0;
}
function onEvent(ev) {
  if (!REC) return;
  capRoll(ev.t);
  var g = capGroup(ev.kind);
  /* in low-space mode keep only your own button taps (never false) */
  if ((g !== "spike" && REC.capN[g] >= CAPS[g]) || (REC.low && g !== "btn")) { REC.capOver++; return; }
  var cs = Math.round(ev.t * 100) & 0xffff;
  if (g === "spike") {
    if (REC.spk.length < CAPS.spike) { REC.spk.push({ cs: cs, a: ev.a, b: ev.b }); return; }
    var lo = 0;
    for (var i = 1; i < REC.spk.length; i++) if (REC.spk[i].a < REC.spk[lo].a) lo = i;
    if (ev.a > REC.spk[lo].a) REC.spk[lo] = { cs: cs, a: ev.a, b: ev.b };
    REC.spkOver++;
    return;
  }
  REC.capN[g]++;
  writeStillRun();
  recWrite([0x10 | ev.kind, cs & 255, cs >> 8, ev.a, ev.b]);
}

/* ---------- start / stop ---------- */
function startRec(why, firstMove) {
  if (REC) return;
  /* recording always wins over calibration streaming: a stream left on by the phone
     must never leave a recording empty (seen on the real pen 2026-12-21) */
  if (RAW) { RAW = 0; RAWBUF = []; if (rawTimer) clearTimeout(rawTimer); rawTimer = 0; }
  BOOT.sid++;
  try { S.writeJSON("kvboot", BOOT); } catch (e) { }
  var now = getTime();
  REC = { sid: BOOT.sid.toString(36), t0: now, first: firstMove || now, last: now,
    why: why, buf: [], n: -1, off: 0, still: 0, full: 0, secs: 0, bufSecs: 0,
    sum: CFG.sum || 5, g: { n: 0 }, capW: 0, capN: { spike: 0, sweep: 0, btn: 0 }, capOver: 0, spkOver: 0, spk: [] };
  /* back-dated start: the pen was already moving for ~20 s */
  try {
    S.writeJSON("kvm" + REC.sid, { sid: REC.sid, boot: BOOT.n, t0: REC.t0, first: REC.first,
      t1: null, last: null, why: why, fw: KV_FW, sum: REC.sum, gyro: CFG.gyro ? 1 : 0,
      cfg: featOpts() });
  } catch (e) { REC.full = 1; }
  FEAT = KVFeatures(featOpts());
  FEAT.onSecond = onSecond;
  FEAT.onEvent = onEvent;
  AUTO.started(now);
  Puck.accelOn(26);
  if (!CFG.gyro) Puck.accelWr(0x11, 0); /* gyro off */
  signal(LED2);
  adv();
}

/* Whatever goes wrong while saving, stopping ALWAYS finishes: recording ends,
   the pen goes back to low power and the red signal shows. */
function stopRec(why, lastMove) {
  if (!REC) return;
  var f = FEAT;
  FEAT = null;
  try {
    REC.stopping = 0;
    if (f) { f.onEvent = onEvent; f.finish(); }
    REC.stopping = 1;
    /* a part-filled summary period */
    if (REC.g.n) {
      var G = REC.g;
      G.f = (G.f & ~1) | G.still;
      if (G.still && !(G.f & 6)) REC.still += G.n;
      else { writeStillRun(); recWrite([summaryByte(G.f), KVenc(G.e / G.n), G.pk], G.n); }
      G.n = 0;
    }
    capRoll(1e9);
    writeStillRun();
    flush();
  } catch (e) { }
  try {
    var m = S.readJSON("kvm" + REC.sid, 1) || { sid: REC.sid, boot: BOOT.n, t0: REC.t0, first: REC.first, sum: REC.sum };
    m.t1 = getTime();
    m.last = lastMove || REC.last;
    m.stopWhy = why;
    m.n = REC.n + 1;
    m.full = REC.full;
    m.low = REC.low ? 1 : 0;
    S.writeJSON("kvm" + REC.sid, m);
  } catch (e) { }
  REC = null;
  AUTO.reset();
  Puck.accelOn(1.6);
  signal(LED1);
  adv();
}

/* ---------- motion ---------- */
Puck.on("accel", function (a) {
  var t = getTime();
  if (RAW) {
    RAWBUF.push(Math.round(t * 1000) & 0x7fff, a.acc.x, a.acc.y, a.acc.z,
      a.gyro ? a.gyro.x : 0, a.gyro ? a.gyro.y : 0, a.gyro ? a.gyro.z : 0);
    if (RAWBUF.length >= 35) {
      var ab = new Int16Array(RAWBUF);
      Bluetooth.println("@R" + btoa(E.toString(new Uint8Array(ab.buffer))));
      RAWBUF = [];
    }
    return;
  }
  if (REC && FEAT) {
    FEAT.push(t, a.acc.x, a.acc.y, a.acc.z,
      CFG.gyro && a.gyro ? a.gyro.x : undefined, a.gyro ? a.gyro.y : 0, a.gyro ? a.gyro.z : 0);
  } else {
    var s = AUTO.idle(t, a.acc.x, a.acc.y, a.acc.z);
    if (s) startRec("auto", s.start);
  }
});

/* ---------- button ---------- */
var btnTimer = 0;
setWatch(function (e) {
  if (e.state) {
    btnTimer = setTimeout(function () {
      btnTimer = 0;
      if (REC) stopRec("button", getTime()); else startRec("button", getTime());
    }, CFG.longMs);
  } else if (btnTimer) {
    clearTimeout(btnTimer);
    btnTimer = 0;
    if (REC && FEAT) FEAT.button(getTime(), 4);
    digitalPulse(REC ? LED3 : LED1, 1, 400);
  }
}, BTN, { edge: "both", repeat: true, debounce: 25 });

/* ---------- sessions on the pen ---------- */
function sessionIds() {
  var out = [];
  S.list(/^kvm/).forEach(function (f) { out.push(f.substr(3)); });
  return out;
}
function waitingCount() {
  var n = 0;
  sessionIds().forEach(function (s) { if (!REC || s !== REC.sid) n++; });
  return n;
}
function adv() {
  try {
    NRF.setAdvertising({}, { name: "Kavana " + NRF.getAddress().substr(12, 5).replace(":", ""),
      interval: 1000, manufacturer: 0x0590, manufacturerData: [0x4b, waitingCount(), REC ? 1 : 0] });
  } catch (e) { }
}

/* trim the 0xFF tail of a chunk */
function chunkData(name) {
  var d = S.read(name);
  if (!d) return "";
  var end = d.length;
  /* records never start with 0xFF; walk records to find the end exactly */
  var i = 0;
  while (i < end) {
    var c = d.charCodeAt(i);
    if (c >= 0x80 && c < 0xff) i += 3; else if (c === 2) i += 3;
    else if (c > 0x10 && c < 0x20) i += 5;
    else if (c === 4) i += 5; else if (c === 5) i += 2 + d.charCodeAt(i + 1);
    else break;
  }
  return d.substr(0, i > end ? end : i);
}

/* ---------- commands from the phone ---------- */
var KV = {
  hello: function (phoneMs) {
    var st = REC ? Math.round(getTime() - REC.last) : null;
    Bluetooth.println("@H" + JSON.stringify({ fw: KV_FW, now: getTime(), boot: BOOT.n,
      bat: E.getBattery(), free: S.getFree(), rec: !!REC, recSid: REC ? REC.sid : null,
      stillFor: st, s: sessionIds(), cfg: CFG,
      cap: Math.round(S.getFree() / ((CFG.sum || 5) > 1 ? 160 : 310)) }));
  },
  get: function (sid) {
    if (REC && sid === REC.sid) { Bluetooth.println("@X" + sid + ",recording"); return; }
    var m = S.readJSON("kvm" + sid, 1);
    if (!m) { Bluetooth.println("@X" + sid + ",missing"); return; }
    Bluetooth.println("@M" + JSON.stringify(m));
    var n = 0;
    function next() {
      var name = "kvd" + sid + "_" + n;
      var d = S.read(name) !== undefined ? chunkData(name) : null;
      if (d === null) { Bluetooth.println("@E" + sid + "," + n); return; }
      for (var k = 0; k * 240 < d.length; k++) {
        Bluetooth.println("@D" + n + "," + k + "," + btoa(d.substr(k * 240, 240)));
      }
      Bluetooth.println("@K" + n + "," + d.length + "," + E.CRC32(d));
      n++;
      setTimeout(next, 20);
    }
    next();
  },
  ack: function (sid) {
    if (REC && sid === REC.sid) return;
    S.list(new RegExp("^kvd" + sid + "_")).forEach(function (f) { S.erase(f); });
    S.erase("kvm" + sid);
    Bluetooth.println("@A" + sid);
    adv();
  },
  time: function (phoneMs) {
    /* changing the clock mid-recording would make the recorder "catch up" over
       the jump (after a battery change that is decades); set it after it stops */
    if (!REC) setTime(phoneMs / 1000);
    Bluetooth.println("@T" + getTime());
  },
  cfg: function (c) {
    for (var k in c) CFG[k] = c[k];
    try { S.writeJSON("kvcfg", CFG); } catch (e) { }
    AUTO = KVAuto(CFG.auto);
    if (REC) AUTO.started(REC.last);
    Bluetooth.println("@C" + JSON.stringify(CFG));
  },
  raw: function (on) {
    if (on && REC) stopRec("phone", REC.last);
    RAW = on ? 1 : 0;
    if (rawTimer) clearTimeout(rawTimer);
    rawTimer = RAW ? setTimeout(function () { KV.raw(0); }, 600000) : 0; /* 10 min max */
    RAWBUF = [];
    if (RAW) { Puck.accelOn(26); }
    else if (!REC) { Puck.accelOn(1.6); }
    Bluetooth.println("@r" + RAW);
  },
  /* after a sync, when nothing is recording: reclaim erased space, then restart */
  tidy: function () {
    if (REC || RAW) { Bluetooth.println("@Y0"); return; }
    Bluetooth.println("@Y1");
    setTimeout(function () { S.compact(); load(); }, 500);
  },
  stop: function () {
    if (REC) stopRec("phone", REC.last);
    Bluetooth.println("@S");
  }
};

/* ---------- boot ---------- */
/* a recording cut by a battery bump: close its meta so the phone can read it */
sessionIds().forEach(function (sid) {
  var m = S.readJSON("kvm" + sid, 1);
  if (m && m.t1 === null) {
    var n = 0;
    while (S.read("kvd" + sid + "_" + n) !== undefined) n++;
    m.n = n;
    m.stopWhy = "power";
    try { S.writeJSON("kvm" + sid, m); } catch (e) { }
  }
});
var rawTimer = 0;
/* calibration streaming must never outlive the connection */
NRF.on("disconnect", function () {
  if (RAW) { RAW = 0; RAWBUF = []; if (rawTimer) clearTimeout(rawTimer); rawTimer = 0; if (!REC) Puck.accelOn(1.6); }
});
/* flush to flash at least every 30 s while recording (battery bump safety) */
setInterval(function () { if (REC) flush(); }, 30000);
Puck.accelOn(1.6);
adv();
