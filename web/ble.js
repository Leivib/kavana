// Pen connection, per docs/SPEC.md §4. Two transports with the same shape
// {address, name, onLine(cb)->unsubscribe, onState(cb)->unsubscribe, write(str), close()}:
//  - in the Android app (Capacitor): ./gen/ble-capacitor.js openPen() (native plugin)
//  - in Chrome: openWebPen() below (Web Bluetooth, Nordic UART)
// The Pen class on top sends "\x10<js>\n" commands and waits for "@" answer lines.
// Everything that does not start with "@" (prompts, debug prints) is ignored.

const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // phone -> pen
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // pen -> phone

export class BleError extends Error {}

export const isNativeApp = () => { try { return !!window.Capacitor?.isNativePlatform?.(); } catch { return false; } };
export const bleSupported = () => isNativeApp() || (typeof navigator !== 'undefined' && !!navigator.bluetooth);

function withTimeout(p, ms, msg) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new BleError(msg)), ms); })]).finally(() => clearTimeout(t));
}

// The pen chosen in this visit. Reconnecting to it needs no tap (only choosing does),
// so a dropped link during setup or sync can be picked up again by itself.
let rememberedDevice = null;

/** Web Bluetooth transport. The first time it must be called from a tap (browser rule). */
export async function openWebPen() {
  if (!navigator.bluetooth) throw new BleError('This browser has no Bluetooth. Use Chrome on Android.');
  let device = rememberedDevice;
  const lastId = localStorage.getItem('kv_pen_id');
  if (!device && lastId && navigator.bluetooth.getDevices) {
    try { device = (await navigator.bluetooth.getDevices()).find((d) => d.id === lastId) || null; } catch { /* use the chooser */ }
  }
  if (!device) {
    try {
      device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: 'Kavana' }, { namePrefix: 'Puck.js' }, { services: [NUS] }],
        optionalServices: [NUS],
      });
    } catch (e) {
      if (e.name === 'NotFoundError') throw new BleError('No pen chosen. Tap again and pick your pen from the list.');
      throw new BleError('Bluetooth would not start: ' + e.message);
    }
  }
  localStorage.setItem('kv_pen_id', device.id);
  rememberedDevice = device;
  const lineCbs = new Set(), stateCbs = new Set();
  const emitState = (st) => { for (const cb of stateCbs) { try { cb(st); } catch (e) { console.error(e); } } };
  let rx = null, buf = '', closed = false;
  // Espruino flow control: the pen sends XOFF (19) when its input buffer is filling up
  // (for example while it writes to flash) and XON (17) when it can take more.
  let paused = false, resume = null;
  device.addEventListener('gattserverdisconnected', () => { rx = null; emitState('disconnected'); });
  try {
    emitState('connecting');
    const server = await withTimeout(device.gatt.connect(), 15000, "Couldn't connect to the pen. Is it close by and awake? Press its button once and try again.");
    const svc = await withTimeout(server.getPrimaryService(NUS), 8000, 'The pen did not offer its data channel.');
    rx = await svc.getCharacteristic(NUS_RX);
    const tx = await svc.getCharacteristic(NUS_TX);
    tx.addEventListener('characteristicvaluechanged', (ev) => {
      const dv = ev.target.value;
      for (let i = 0; i < dv.byteLength; i++) {
        const b = dv.getUint8(i);
        if (b === 19) { paused = true; continue; }
        if (b === 17) { paused = false; if (resume) { resume(); resume = null; } continue; }
        buf += String.fromCharCode(b);
      }
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        for (const cb of lineCbs) { try { cb(line); } catch (e) { console.error(e); } }
      }
      if (buf.length > 65536) buf = '';
    });
    await tx.startNotifications();
    emitState('ready');
  } catch (e) {
    try { device.gatt.disconnect(); } catch { /* ignore */ }
    throw e instanceof BleError ? e : new BleError(e.message || String(e));
  }
  let chain = Promise.resolve();
  return {
    address: device.id,
    name: device.name || null,
    onLine(cb) { lineCbs.add(cb); return () => lineCbs.delete(cb); },
    onState(cb) { stateCbs.add(cb); return () => stateCbs.delete(cb); },
    /** Writes text (bytes 0-255) in 20-byte pieces, in order; writeValueWithoutResponse when available. */
    write(text) {
      const job = chain.then(async () => {
        if (closed || !rx) throw new BleError('The pen is not connected.');
        const bytes = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
        // with response: each packet is confirmed delivered before the next goes out
        const safe = typeof rx.writeValueWithResponse === 'function';
        for (let i = 0; i < bytes.length; i += 20) {
          if (paused) {
            // wait for XON, but never forever (the pen may have missed sending it)
            await Promise.race([new Promise((r) => { resume = r; }), new Promise((r) => setTimeout(r, 3000))]);
            paused = false;
          }
          const piece = bytes.slice(i, i + 20);
          if (safe) await rx.writeValueWithResponse(piece); else await rx.writeValue(piece);
        }
      });
      chain = job.catch(() => {});
      return job;
    },
    async close() {
      if (closed) return;
      closed = true;
      try { device.gatt.disconnect(); } catch { /* ignore */ }
      lineCbs.clear();
      stateCbs.clear();
    },
  };
}

async function openTransport() {
  if (!isNativeApp()) return openWebPen();
  const mod = await import('./gen/ble-capacitor.js');
  const saved = localStorage.getItem('kv_pen_addr');
  if (saved) {
    try { return await mod.openPen({ address: saved }); } catch (e) { console.warn('saved pen not reachable, showing the list', e); }
  }
  return mod.openPen({});
}

export class Pen {
  constructor() {
    this.t = null; // transport
    this.offs = [];
    this.waiters = [];
    this.listeners = new Set();
    this.log = [];
    this.other = []; // non-"@" lines (e.g. an "Uncaught ..." error from the pen)
  }

  /** The last error the pen printed, if any (to show instead of a vague timeout). */
  lastPenError() {
    for (let i = this.other.length - 1; i >= 0; i--) if (/error|uncaught|out of memory|not enough|full/i.test(this.other[i])) return this.other[i];
    return null;
  }

  get connected() { return !!this.t; }
  get address() { return this.t?.address || localStorage.getItem('kv_pen_addr') || null; }

  async connect() {
    if (this.t) return;
    let t;
    try { t = await openTransport(); } catch (e) { throw e instanceof BleError ? e : new BleError(e.message || String(e)); }
    this.t = t;
    if (t.address) localStorage.setItem('kv_pen_addr', t.address);
    this.offs = [
      t.onLine((raw) => {
        const line = String(raw).replace(/\r/g, '').replace(/^[>\s]+/, ''); // drop an Espruino prompt in front
        if (line.startsWith('@')) this._line(line);
        else if (line.trim()) { this.other.push(line.trim().slice(0, 200)); if (this.other.length > 20) this.other.shift(); }
      }),
      t.onState((st) => { if (st === 'disconnected') this._onDisconnect(); }),
    ];
  }

  disconnect() {
    const t = this.t;
    this._onDisconnect();
    try { t?.close(); } catch { /* ignore */ }
  }

  _onDisconnect() {
    for (const off of this.offs) { try { off(); } catch { /* ignore */ } }
    this.offs = [];
    this.t = null;
    const w = this.waiters;
    this.waiters = [];
    for (const x of w) x.reject(new BleError('The pen disconnected.'));
  }

  _line(line) {
    this.log.push(line.length > 120 ? line.slice(0, 120) + '…' : line);
    if (this.log.length > 50) this.log.shift();
    for (const l of this.listeners) { try { l(line); } catch (e) { console.error(e); } }
    for (const w of [...this.waiters]) {
      if (w.test(line)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(line);
      }
    }
  }

  onLine(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** Waits for the next "@" line that matches `test` (a prefix string or a function). */
  waitFor(test, timeoutMs, what = 'an answer') {
    const fn = typeof test === 'string' ? (l) => l.startsWith(test) : test;
    return new Promise((resolve, reject) => {
      const w = { test: fn, resolve: (v) => { clearTimeout(w.t); resolve(v); }, reject: (e) => { clearTimeout(w.t); reject(e); } };
      w.t = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new BleError(`The pen did not send ${what} in time.`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }

  /** Writes raw text; the transport splits it for Bluetooth. */
  write(text) {
    if (!this.t) return Promise.reject(new BleError('The pen is not connected.'));
    return this.t.write(text);
  }

  /** Sends one JS command and waits for the answer line starting with `expect`. */
  async cmd(js, expect, timeoutMs = 8000, what) {
    const p = expect ? this.waitFor(expect, timeoutMs, what || `an answer to ${js.split('(')[0]}`) : null;
    try {
      await this.write('\x10' + js + '\n');
    } catch (e) {
      p?.catch(() => {});
      throw e;
    }
    return p;
  }
}


export const pen = new Pen();
