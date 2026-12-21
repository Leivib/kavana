// Stand-ins for core/*.js, used ONLY by the worker tests so each case can control exactly
// which marks / lines a recording has. They follow the same contract as the real
// core/process.js (processPenItems) and friends; real-core.test.mjs checks the real thing.
//
// Fake recording format: UTF-8 JSON {dur, marks, lineReturns, drifts, still:[[i0,i1]]}
// (seconds since t0), padded with 0xFF to 2048-byte chunks.
import { parseOldCsv } from '../../src/csv.js';

const JAN_2024_SEC = Date.UTC(2024, 0, 1) / 1000;
export const CHUNK_SIZE = 2048;
export const TEFILLOS = ['Shacharis', 'Mincha', 'Maariv'];
export const DEFAULT_START = { Shacharis: 'hodu', Mincha: 'ashrei', Maariv: 'vehu_rachum' };

export const calls = { process: [], position: [], failSid: null };

export function encodeFake(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const n = Math.ceil(bytes.length / CHUNK_SIZE) * CHUNK_SIZE;
  const out = new Uint8Array(n).fill(0xff);
  out.set(bytes);
  return Buffer.from(out).toString('base64');
}

export function decodeChunks(chunks) {
  const all = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  let end = all.indexOf(0xff);
  if (end < 0) end = all.length;
  const f = JSON.parse(all.subarray(0, end).toString('utf8'));
  const seconds = Array.from({ length: f.dur }, (_, i) => ({ i, still: (f.still || []).some(([a, b]) => i >= a && i < b) }));
  const stillRuns = (f.still || []).map(([i0, i1]) => ({ i0, i1 }));
  return { seconds, events: [], stillRuns, durationSec: f.dur, _fake: f };
}

export function fixClock(meta, hello, phoneNowMs) {
  const offsetMs = phoneNowMs - hello.now * 1000;
  if (meta.boot === hello.boot) return { offsetMs, timeUnknown: false };
  if (meta.t0 >= JAN_2024_SEC) return { offsetMs: 0, timeUnknown: false };
  return { offsetMs: 0, timeUnknown: true };
}

export function guessTefillah(startMs) {
  const h = (new Date(startMs).getUTCHours() + 19) % 24; // UTC-5
  return h < 12 ? 'Shacharis' : h < 18 ? 'Mincha' : 'Maariv';
}

export function estimatePosition(input) {
  calls.position.push(input);
  if (!input.tefillah) return null;
  const section = input.tefillah === 'Mincha' ? 'ashrei-mincha' : 'ashrei';
  return { section, sectionName: 'Ashrei', paragraph: 2, confidence: 0.6, level: 'medium', candidates: [{ section, p: 0.6 }] };
}

export function learnTimeline(confirmed) {
  return { learnedFrom: confirmed.length };
}

export function processPenItems(items, settings = {}) {
  calls.process.push({ items, settings });
  const parts = [];
  const unknownTime = [];
  for (const it of items) {
    if (calls.failSid !== null && it.meta.t0 === calls.failSid) throw new Error('broken recording');
    const d = decodeChunks(it.chunks);
    const clock = fixClock(it.meta, it.hello, it.phoneNowMs);
    const key = `${it.meta.boot}:${it.meta.sid}`;
    if (clock.timeUnknown) {
      unknownTime.push({ key, seconds: d.durationSec });
      continue;
    }
    const t0ms = it.meta.t0 * 1000 + clock.offsetMs;
    let a = -1;
    let b = -1;
    d.seconds.forEach((s, i) => {
      if (!s.still) {
        if (a < 0) a = i;
        b = i;
      }
    });
    if (a < 0) continue;
    parts.push({ key, d, t0ms, startMs: t0ms + a * 1000, endMs: t0ms + (b + 1) * 1000, a, b });
  }
  parts.sort((x, y) => x.startMs - y.startMs);
  const groups = [];
  for (const p of parts) {
    const g = groups[groups.length - 1];
    if (g && p.startMs - g.endMs < 10 * 60000) {
      g.endMs = Math.max(g.endMs, p.endMs);
      g.parts.push(p);
    } else groups.push({ startMs: p.startMs, endMs: p.endMs, parts: [p] });
  }
  const sessions = [];
  const dropped = [];
  for (const g of groups) {
    const base = Math.min(...g.parts.map((p) => p.t0ms));
    const off = (p) => Math.round((p.t0ms - base) / 1000);
    const W = Math.min(...g.parts.map((p) => off(p) + p.a));
    const E = Math.max(...g.parts.map((p) => off(p) + p.b + 1));
    const tefillah = guessTefillah(g.startMs, settings);
    const dropMarks = settings.params && settings.params.dropMarks;
    const marks = [];
    const lineReturns = [];
    const drifts = [];
    for (const p of g.parts) {
      const f = p.d._fake;
      for (const m of dropMarks ? [] : f.marks || []) {
        const t = off(p) + m;
        marks.push({ tSec: t - W, tMs: base + t * 1000, position: estimatePosition({ tefillah, markSec: t - W, duration: E - W }) });
      }
      for (const l of f.lineReturns || []) lineReturns.push(off(p) + l - W);
      for (const x of f.drifts || []) drifts.push({ t0: off(p) + x.t0 - W, t1: off(p) + x.t1 - W, position: null });
    }
    const s = {
      penKeys: g.parts.map((p) => p.key),
      startMs: g.startMs,
      endMs: g.endMs,
      tefillah,
      date: new Date(g.startMs).toISOString().slice(0, 10),
      metrics: { minutes: Math.round((E - W) / 60), seconds: E - W, drifts: drifts.length, focusPct: NaN, lpm: null, lines: null, marks: marks.length },
      marks,
      drifts,
      minutes: [],
      lineReturns,
      raw: { spikesSeen: marks.length * 3, tapsAccepted: marks.length, linesRejectedWhy: { tooSoon: 1 }, returnSign: 1 },
      params: { version: 1, source: 'stub' },
      gyro: false,
      suspect: g.parts.some((p) => p.d._fake && p.d._fake.odd) ? 'This looks more like the pen being carried than pointing along lines.' : null,
    };
    if (g.endMs - g.startMs < 2 * 60000) dropped.push(s);
    else sessions.push(s);
  }
  return { sessions, dropped, unknownTime };
}

export const stubCore = {
  CHUNK_SIZE,
  TEFILLOS,
  DEFAULT_START,
  processPenItems,
  decodeChunks,
  fixClock,
  estimatePosition,
  learnTimeline,
  parseOldCsv,
};
