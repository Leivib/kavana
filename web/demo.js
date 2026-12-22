// Sample data for ?demo=1 ONLY. This file is loaded with a dynamic import() when the URL
// has ?demo=1, and nothing from it is ever saved to the server or to phone storage.
import { dayKey } from './ui.js';
import { FIRMWARE_VERSION } from './gen/firmware.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const SECTS = {
  shacharis: [['hodu', 'Hodu', 0], ['shema', 'Shema', 0.42], ['amidah', 'Shemoneh Esrei', 0.58], ['tachanun', 'Tachanun', 0.8], ['ashrei', 'Ashrei', 0.88]],
  mincha: [['ashrei', 'Ashrei', 0], ['amidah', 'Shemoneh Esrei', 0.3], ['tachanun', 'Tachanun', 0.72], ['aleinu', 'Aleinu', 0.9]],
  maariv: [['vehu_rachum', 'Vehu Rachum', 0], ['shema', 'Shema', 0.15], ['amidah', 'Shemoneh Esrei', 0.55], ['aleinu', 'Aleinu', 0.88]],
};
const START = { shacharis: [7, 12], mincha: [13, 44], maariv: [20, 31] };
const LEN = { shacharis: 38, mincha: 16, maariv: 19 };

function makeSession(r, id, tef, dayMs, focus, opts = {}) {
  const [h, m] = START[tef];
  const start = new Date(dayMs);
  start.setHours(h, m + Math.round((r() - 0.5) * 14), Math.round(r() * 59), 0);
  const minutes = Math.max(8, Math.round(LEN[tef] * (0.85 + r() * 0.3)));
  const startMs = start.getTime();
  const endMs = startMs + minutes * 60000;
  const durS = minutes * 60;
  const driftN = focus >= 80 ? 1 + Math.round(r()) : focus >= 65 ? 2 + Math.round(r() * 2) : 4 + Math.round(r() * 2);
  const drifts = [];
  for (let i = 0; i < driftN; i++) {
    const t0 = Math.round(durS * (0.1 + 0.35 * r() + (i % 2) * 0.05));
    drifts.push({ t0, t1: t0 + 40 + Math.round(r() * 60) });
  }
  drifts.sort((a, b) => a.t0 - b.t0);
  const marksN = opts.marks ?? (r() < 0.45 ? 1 + Math.round(r()) : 0);
  const markT = [];
  for (let i = 0; i < marksN; i++) markT.push(Math.round(durS * (0.45 + 0.4 * r())));
  markT.sort((a, b) => a - b);
  const lpm = +(4.4 + r() * 1.4 + (focus - 70) / 30).toFixed(1);
  const lines = Math.round(lpm * minutes);
  const lineReturns = Array.from({ length: lines }, (_, i) => Math.round((i + 0.5) * (durS / lines)));
  const perMinute = Array.from({ length: minutes }, (_, i) => {
    const t = i * 60 + 30;
    const inDrift = drifts.some((d) => t >= d.t0 - 30 && t <= d.t1 + 30);
    return Math.round(Math.max(20, Math.min(98, (inDrift ? focus - 38 : focus + 6) + (r() - 0.5) * 10)));
  });
  const sections = SECTS[tef].map(([key, name, f]) => ({ key, name, startSec: Math.round(f * durS) }));
  return {
    id, tefillah: tef, startMs, endMs, excluded: false, deleted: false, feeling: null,
    metrics: { minutes, drifts: drifts.length, lpm, marks: markT.length, focusPct: focus },
    detected: {
      lineReturns, marks: markT, drifts,
      raw: { spikes: 8 + Math.round(r() * 20), tapPairs: markT.length + 1 + Math.round(r() * 3), tapsAccepted: markT.length * 2 + Math.round(r() * 2), reversals: lines + 20 + Math.round(r() * 30), linesRejected: 20 + Math.round(r() * 30) },
    },
    perMinute, sections,
  };
}

export function makeDemo() {
  const r = rng(7);
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const sessions = [], marks = [], checkins = [];
  let id = 100;
  const nowH = new Date().getHours() + new Date().getMinutes() / 60;
  for (let d = 34; d >= 0; d--) {
    const day = today.getTime() - d * 864e5;
    for (const tef of ['shacharis', 'mincha', 'maariv']) {
      if (d === 0) {
        if (tef === 'shacharis') {
          const s = makeSession(r, 's' + id++, tef, day, 82, { marks: 2 });
          s.startMs = new Date(day).setHours(7, 12, 0, 0);
          s.endMs = s.startMs + 38 * 60000;
          s.metrics.minutes = 38; s.metrics.drifts = 2; s.metrics.lpm = 5.2;
          s.detected.drifts = [{ t0: 410, t1: 470 }, { t0: 690, t1: 760 }];
          s.detected.marks = [1590, 1880];
          s.perMinute = s.perMinute.slice(0, 38);
          while (s.perMinute.length < 38) s.perMinute.push(85);
          s.perMinute = s.perMinute.map((v, i) => ((i >= 6 && i <= 8) || (i >= 11 && i <= 13) ? 44 + (i % 3) * 4 : Math.max(v, 78)));
          s.sections = [{ key: 'hodu', name: 'Pesukei', startSec: 0 }, { key: 'shema', name: 'Shema', startSec: 960 }, { key: 'amidah', name: 'Shemoneh Esrei', startSec: 1320 }, { key: 'tachanun', name: 'Tachanun', startSec: 1860 }];
          s.coach = { title: 'Strong Shacharis', text: "You held focus through Shema and Shemoneh Esrei. Both drifts came in Pesukei d'Zimra, so slow down at Ashrei tomorrow." };
          sessions.push(s);
          marks.push({ id: 'm1', sessionId: s.id, t: 1590, section: 'amidah', paragraph: 3, confidence: 0.74, candidates: [{ section: 'amidah', p: 0.74 }, { section: 'shema', p: 0.18 }], confirmed: false });
          marks.push({ id: 'm2', sessionId: s.id, t: 1880, section: 'tachanun', paragraph: 1, confidence: 0.46, candidates: [{ section: 'tachanun', p: 0.46 }, { section: 'amidah', p: 0.4 }], confirmed: false });
        }
        if (tef === 'mincha' && nowH > 15) sessions.push(makeSession(r, 's' + id++, tef, day, 70));
        continue;
      }
      const miss = (tef === 'mincha' && r() < 0.18) || (tef === 'maariv' && r() < 0.12);
      if (miss) continue;
      const base = tef === 'shacharis' ? 76 : tef === 'mincha' ? 65 : 72;
      const trend = (34 - d) * 0.18;
      const minyan = r() < 0.7, bed = r() < 0.6, phone = r() < 0.35;
      const focus = Math.round(Math.max(38, Math.min(95, base + trend + (minyan ? 6 : -6) + (bed ? 4 : -3) + (phone ? -6 : 2) + (r() - 0.5) * 10)));
      const s = makeSession(r, 's' + id++, tef, day, focus);
      if (d === 1 && tef === 'mincha') s.suspect = 'It lasted only 3 minutes and the pen hardly moved. Maybe it was in your pocket?';
      sessions.push(s);
      if (r() < 0.85) checkins.push({ sessionId: s.id, minyan, bedBefore11: bed, phoneBefore: phone });
      s.detected.marks.forEach((t, i) => {
        const sec = s.sections.filter((x) => x.startSec <= t).pop();
        marks.push({ id: `m${s.id}_${i}`, sessionId: s.id, t, section: sec?.key, confidence: 0.6, confirmed: true });
      });
    }
  }
  const dayAgo = (n) => Date.now() - n * 864e5;
  const words = [
    { id: 'w1', he: 'בְּרַחֲמִים', en: 'with mercy', createdMs: dayAgo(0.2), count: 3 },
    { id: 'w2', he: 'גְּבוּרוֹת', en: 'mighty deeds', createdMs: dayAgo(1), count: 1 },
    { id: 'w3', he: 'סוֹמֵךְ', en: 'supports', createdMs: dayAgo(2), count: 2 },
    { id: 'w4', he: 'נוֹפְלִים', en: 'the fallen', createdMs: dayAgo(3), count: 1 },
    { id: 'w5', he: 'מַתִּיר', en: 'releases', createdMs: dayAgo(9), count: 1 },
    { id: 'w6', he: 'אֲסוּרִים', en: 'the bound, prisoners', createdMs: dayAgo(12), count: 2 },
    { id: 'w7', he: 'חוֹנֵן', en: 'graciously gives', createdMs: dayAgo(15), count: 1 },
  ];
  const settings = { startPoints: { shacharis: 'hodu', mincha: 'ashrei', maariv: 'vehu_rachum' } };
  return {
    state: { sessions, marks, words, checkins, settings, calibration: null },
    pen: { bat: 86, free: 61440, cap: 1310, fw: FIRMWARE_VERSION, lastSync: new Date().setHours(7, 52, 0, 0), cfg: { log: 0 } },
  };
}

/** A pretend sync result so the after-sync screens can be checked in demo mode. */
export function makeDemoSync() {
  const r = rng(Date.now() & 0xffff);
  const now = Date.now();
  const h = new Date().getHours();
  const tef = h < 12 ? 'shacharis' : h < 18 ? 'mincha' : 'maariv';
  const s = makeSession(r, 'demo' + now, tef, now, 77, { marks: 1 });
  s.endMs = now - 6 * 60000;
  s.startMs = s.endMs - s.metrics.minutes * 60000;
  s.detected.raw = { spikes: 23, tapPairs: 3, tapsAccepted: 4, reversals: 180, linesRejected: 31 };
  const durS = s.metrics.minutes * 60;
  s.detected.lineReturns = Array.from({ length: 149 }, (_, i) => Math.round((i + 0.5) * (durS / 149)));
  s.metrics.lpm = +(149 / s.metrics.minutes).toFixed(1);
  const first = s.sections[1] || s.sections[0];
  const mark = { id: 'mk' + now, sessionId: s.id, t: s.detected.marks[0], section: first.key, paragraph: 1, confidence: 0.55, candidates: [{ section: first.key, p: 0.55 }], confirmed: false };
  return { sessions: [s], marks: [mark] };
}

export const demoToday = () => dayKey(Date.now());
