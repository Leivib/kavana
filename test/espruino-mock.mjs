// A small fake Puck.js so the real firmware (dist/kavana.fw.js) can run in Node.
// Flash rules are enforced: a write may only turn 0xFF bytes into data, like real flash.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { crc32 } from '../tools/crc32.mjs';

export function makePuck({ flash = null, capacity = 40000 } = {}) {
  const files = flash || new Map(); // name -> Uint8Array
  let now = 1000;
  let timers = [];
  let tid = 1;
  const out = [];
  const leds = [];
  const listeners = {};
  let accelRate = 0;
  let watch = null;
  let advertising = null;

  const toBytes = (d) => {
    if (typeof d === 'string') return Uint8Array.from(d, (c) => c.charCodeAt(0) & 255);
    return Uint8Array.from(d);
  };
  const toStr = (u8) => Buffer.from(u8).toString('latin1');
  const used = () => { let n = 0; for (const [k, v] of files) n += v.length + 32 + k.length; return n; };

  const Storage = {
    read(name, off, len) { const f = files.get(name); if (!f) return undefined; const s = toStr(f); return off === undefined ? s : s.substr(off, len === undefined ? undefined : len); },
    readJSON(name) { const f = files.get(name); if (!f) return undefined; try { return JSON.parse(toStr(f)); } catch { return undefined; } },
    writeJSON(name, obj) {
      const b = toBytes(JSON.stringify(obj));
      const old = files.get(name);
      if (used() - (old ? old.length + 32 + name.length : 0) + b.length + 32 + name.length > capacity) throw new Error('Storage full');
      files.set(name, b); return true;
    },
    write(name, data, offset, size) {
      const b = toBytes(data);
      if (size !== undefined) {
        if (used() + size > capacity) throw new Error('Storage full');
        const f = new Uint8Array(size).fill(255);
        f.set(b, offset || 0);
        files.set(name, f);
        return true;
      }
      if (offset === undefined) { files.set(name, b); return true; }
      const f = files.get(name);
      if (!f) throw new Error('no file ' + name);
      for (let i = 0; i < b.length; i++) {
        if (f[offset + i] !== 255) throw new Error(`flash overwrite in ${name} at ${offset + i}`);
        f[offset + i] = b[i];
      }
      return true;
    },
    erase(name) { files.delete(name); },
    list(re) { return [...files.keys()].filter((k) => !re || re.test(k)); },
    getFree() { return capacity - used(); },
    compact() { },
  };

  const pin = (name) => ({ name, write(v) { leds.push([now, name, v]); }, set() { leds.push([now, name, 1]); }, reset() { leds.push([now, name, 0]); } });
  const ctx = {
    console,
    require: (m) => { if (m === 'Storage') return Storage; throw new Error('no module ' + m); },
    E: {
      toString: (a) => toStr(toBytes(a)),
      CRC32: (s) => crc32(toBytes(s)),
      getBattery: () => 87,
    },
    btoa: (s) => Buffer.from(s, 'latin1').toString('base64'),
    getTime: () => now,
    setTime: (s) => { now = s; },
    setTimeout: (fn, ms) => { const id = tid++; timers.push({ id, at: now + (ms || 0) / 1000, fn }); return id; },
    setInterval: (fn, ms) => { const id = tid++; timers.push({ id, at: now + ms / 1000, fn, every: ms / 1000 }); return id; },
    clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
    clearInterval: (id) => { timers = timers.filter((t) => t.id !== id); },
    digitalPulse: (p, v, ms) => leds.push([now, p.name, 'pulse', ms]),
    setWatch: (fn, p, opts) => { watch = fn; },
    LED1: pin('red'), LED2: pin('green'), LED3: pin('blue'), BTN: pin('btn'),
    Bluetooth: { println: (s) => out.push(String(s)) },
    NRF: { setAdvertising: (a, o) => { advertising = o; }, getAddress: () => 'aa:bb:cc:dd:ee:ff public', on: (ev, fn) => { listeners['nrf:' + ev] = fn; } },
    load: () => { api.reloaded = (api.reloaded || 0) + 1; },
    Puck: {
      on: (ev, fn) => { listeners[ev] = fn; },
      accelOn: (r) => { accelRate = r; },
      accelOff: () => { accelRate = 0; },
      accelWr: () => { },
    },
    Math, JSON, Array, Uint8Array, Int16Array, Float32Array, Object, String, Number, RegExp, Error,
  };
  ctx.global = ctx;
  vm.createContext(ctx);

  const api = {
    files, out, leds, ctx,
    boot() { vm.runInContext(readFileSync(new URL('../dist/kavana.fw.js', import.meta.url), 'utf8'), ctx); return api; },
    get rate() { return accelRate; },
    get adv() { return advertising; },
    advance(sec) {
      const end = now + sec;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        now = t.at;
        if (t.every) t.at += t.every; else timers.shift();
        t.fn();
      }
      now = end;
    },
    accel(ax, ay, az, gx, gy, gz) {
      listeners.accel({ acc: { x: ax, y: ay, z: az }, gyro: { x: gx || 0, y: gy || 0, z: gz || 0 } });
    },
    disconnect() { if (listeners['nrf:disconnect']) listeners['nrf:disconnect'](); },
    press(holdSec) {
      watch({ state: true, time: now });
      api.advance(holdSec);
      watch({ state: false, time: now });
    },
    cmd(js) { out.length = 0; vm.runInContext(js, ctx); return out.slice(); },
    setNow(t) { now = t; },
    get now() { return now; },
  };
  return api;
}
