// "Set up pen" (web/pen.js setupPen) against a simulated Puck that loses messages.
// The REPL side is the fake Puck from espruino-mock.mjs; load() really boots the copied
// firmware, so a successful setup ends with the pen answering KV.hello.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { makePuck } from './espruino-mock.mjs';

// browser bits pen.js touches
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.atob = globalThis.atob || ((s) => Buffer.from(s, 'base64').toString('latin1'));
globalThis.btoa = globalThis.btoa || ((s) => Buffer.from(s, 'latin1').toString('base64'));

const { pen } = await import('../web/ble.js');
const penMod = await import('../web/pen.js');
penMod.SETUP_TIMING.receiptMs = 150;
penMod.SETUP_TIMING.checkMs = 150;
penMod.SETUP_TIMING.retryPauseMs = 5;
penMod.SETUP_TIMING.reconnectPauseMs = 5;

/** A Bluetooth link to a fake Puck. `faults` decides what gets lost. */
function fakeLink(puck, faults = {}) {
  const lineCbs = new Set(), stateCbs = new Set();
  let buf = '', writes = 0, dead = false, pending = '';
  const emit = (s) => setTimeout(() => { if (!dead) for (const cb of lineCbs) cb(s); }, 1);
  const ctx = puck.ctx;
  ctx.print = (s) => {
    const line = String(s);
    if (faults.dropReceipt && faults.dropReceipt(line)) return; // the answer is lost on the way back
    emit(line);
  };
  ctx.Bluetooth.println = ctx.print;
  ctx.atob = (s) => Buffer.from(s, 'base64').toString('latin1');
  ctx.reset = () => {};
  ctx.load = () => { const b = ctx.require('Storage').read('.boot0'); if (b) vm.runInContext(b, ctx); };
  const t = {
    address: 'fake', name: 'Puck.js fake',
    onLine(cb) { lineCbs.add(cb); return () => lineCbs.delete(cb); },
    onState(cb) { stateCbs.add(cb); return () => stateCbs.delete(cb); },
    async write(text) {
      if (dead) throw new Error('not connected');
      // Ctrl-C clears a half-typed line, like the real Espruino console
      if (text.includes('\x03')) { pending = ''; text = text.replace(/\x03/g, ''); }
      buf += text;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const cmd = buf.slice(0, nl).replace(/^[\x03\x10]+/, '');
        buf = buf.slice(nl + 1);
        writes++;
        if (faults.disconnectAfter && writes > faults.disconnectAfter) {
          dead = true;
          setTimeout(() => { for (const cb of stateCbs) cb('disconnected'); }, 1);
          return;
        }
        if (faults.swallow && faults.swallow(cmd)) continue; // the command never arrives
        let full = pending ? pending + '\n' + cmd : cmd;
        if (faults.corrupt) full = faults.corrupt(full);
        // an unfinished line (e.g. a lost bracket) waits for "the rest", like Espruino's REPL
        try { new vm.Script(full); } catch { pending = full; continue; }
        pending = '';
        try { vm.runInContext(full, ctx); } catch (e) { emit('Uncaught ' + e.message); }
      }
    },
    close() { dead = true; },
  };
  return t;
}

function attach(t) {
  // same wiring as Pen.connect(), without real Bluetooth
  pen.t = t;
  pen.offs = [
    t.onLine((raw) => {
      const line = String(raw).replace(/\r/g, '').replace(/^[>\s]+/, '');
      if (line.startsWith('@')) pen._line(line);
      else if (line.trim()) pen.other.push(line.trim());
    }),
    t.onState((st) => { if (st === 'disconnected') pen._onDisconnect(); }),
  ];
}

test('setup survives a lost receipt and a lost command, then the pen runs Kavana', async () => {
  const puck = makePuck({ capacity: 40000 });
  let dropped = 0, swallowed = 0;
  attach(fakeLink(puck, {
    dropReceipt: (l) => l === '@W1920' && dropped++ === 0,             // receipt lost, piece did land
    swallow: (cmd) => cmd.includes('"kvfw",atob(') && cmd.includes(',3840);') && swallowed++ === 0, // piece never arrived
  }));
  const r = await penMod.setupPen(() => {});
  assert.equal(dropped, 1, 'the lost receipt was checked, not resent (the piece had arrived)');
  assert.equal(swallowed, 2, 'the piece that never arrived was sent once more');
  assert.equal(r.ok, true);
  assert.equal(r.answered, true, 'the pen answered KV.hello after setup');
  pen.disconnect();
});

test('a setup cut off part way carries on where it stopped next time', async () => {
  const puck = makePuck({ capacity: 40000 });
  attach(fakeLink(puck, { disconnectAfter: 30 }));
  await assert.rejects(() => penMod.setupPen(() => {}), /carries on where it stopped/);
  assert.equal(puck.files.has('.boot0'), false, 'nothing half-copied can start at power-up');
  const partly = puck.files.get('kvfw');
  assert.ok(partly && partly.indexOf(255) > 0, 'part of the software is already on the pen');

  // second try on the same pen: count how many pieces are sent
  let pieces = 0;
  const t = fakeLink(puck, { swallow: (cmd) => { if (cmd.includes('"kvfw",atob(')) pieces++; return false; } });
  attach(t);
  const r = await penMod.setupPen(() => {});
  assert.equal(r.answered, true);
  const total = Math.ceil(puck.files.get('kvfw').length / penMod.SETUP_TIMING.piece);
  assert.ok(pieces < total, `resumed: sent ${pieces} of ${total} pieces`);
  pen.disconnect();
});

test('a piece that arrives with a byte missing does not jam the retries', async () => {
  const puck = makePuck({ capacity: 40000 });
  let broken = 0;
  attach(fakeLink(puck, {
    // drop the closing bracket of the piece at 2880 once: the pen now waits for "the rest"
    corrupt: (cmd) => (cmd.includes(',2880);print') && broken++ === 0 ? cmd.replace(',2880);print', ',2880;print') : cmd),
  }));
  const r = await penMod.setupPen(() => {});
  assert.equal(broken, 2, 'the broken piece was sent once more after clearing the line');
  assert.equal(r.answered, true);
  pen.disconnect();
});

test('if Bluetooth drops part way, setup reconnects by itself and finishes in the same run', async () => {
  const puck = makePuck({ capacity: 40000 });
  attach(fakeLink(puck, { disconnectAfter: 40 }));
  let reconnects = 0;
  const realConnect = pen.connect;
  pen.connect = async function () { if (this.t) return; reconnects++; attach(fakeLink(puck)); };
  const msgs = [];
  try {
    const r = await penMod.setupPen((m) => msgs.push(m));
    assert.equal(r.answered, true, 'the pen runs Kavana after the same tap');
  } finally { pen.connect = realConnect; }
  assert.equal(reconnects, 1);
  assert.ok(msgs.some((m) => /Bluetooth dropped at \d+%\. Reconnecting/.test(m)), msgs.join(' | '));
  pen.disconnect();
});

test('a piece is retried 3 times before setup gives up, and the pen stays safe', async () => {
  const puck = makePuck({ capacity: 40000 });
  let tries = 0;
  attach(fakeLink(puck, { swallow: (cmd) => cmd.includes(',960);print') && ++tries > 0 }));
  await assert.rejects(() => penMod.setupPen(() => {}), /stopped at \d+% \(piece 11 of \d+\)[\s\S]*pen stopped answering[\s\S]*carries on where it stopped/);
  assert.equal(tries, 4, 'first try + 3 retries');
  assert.equal(puck.files.has('.boot0'), false);
  pen.disconnect();
});
