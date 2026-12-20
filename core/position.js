// Where in davening was a mark? An ESTIMATE: the pen cannot see the page.
//
// One input, one output, so a pen with a microphone or camera can replace it later:
//   estimatePosition(input) -> { section, sectionName, paragraph, ref, confidence, level, candidates }
//
// How it works, in plain words:
//  1. Lay the sections from your start point to Aleinu end to end, sized by how much text
//     they have (Shemoneh Esrei counts by time because you stand still for it).
//  2. Pin known moments ("anchors") found in the motion: the long standing-still of
//     Shemoneh Esrei, the short still of covering your eyes for Shema, the still of
//     Tachanun after Shemoneh Esrei. Plus your own learned timing from marks you confirmed.
//  3. Between pins, move forward by line returns (and by time spent pointing, as a backup).
//  4. Turn the distance to the nearest pin into a confidence.
import { sectionsFor } from './siddur.js';

export const POSITION_VERSION = 1;

function activeBetween(a, b, pauses) {
  let t = Math.max(0, b - a);
  for (const p of pauses) {
    const x = Math.max(a, p.t0), y = Math.min(b, p.t1);
    if (y > x) t -= y - x;
  }
  return Math.max(0, t);
}
const countIn = (list, a, b) => list.filter((t) => t > a && t <= b).length;
function normCdf(x) { // Abramowitz-Stegun
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

/** Build the position axis: each section gets [p0, p1). */
export function layout(sections, { amidahSec = 330, secPerLetter = null } = {}) {
  // Shemoneh Esrei is measured in time; convert its expected time into letter units
  // using the reading speed of everything else (secPerLetter), or its own letters.
  let p = 0;
  return sections.map((s) => {
    const size = s.still && secPerLetter ? amidahSec / secPerLetter : s.letters;
    const o = { ...s, p0: p, p1: p + size };
    p += size;
    return o;
  });
}

/** Find anchors (Shemoneh Esrei, Shema, Tachanun) in the still periods. */
export function findAnchors({ stills, duration, sections }) {
  const anchors = [];
  const total = sections.length ? sections[sections.length - 1].p1 : 1;
  const am = sections.find((s) => s.anchor === 'amidah');
  let amidah = null;
  if (am) {
    const expFrac = am.p0 / total;
    let best = null, bestScore = 1e9;
    for (const s of stills) {
      const len = s.t1 - s.t0;
      if (len < 150) continue;
      const score = Math.abs(s.t0 / Math.max(1, duration) - expFrac) - Math.min(len, 600) / 3000;
      if (score < bestScore) { best = s; bestScore = score; }
    }
    if (best) {
      amidah = best;
      anchors.push({ key: 'amidah', t0: best.t0, t1: best.t1, p0: am.p0, p1: am.p1, strength: 1 });
    }
  }
  const sh = sections.find((s) => s.anchor === 'shema');
  if (sh) {
    const before = amidah ? amidah.t0 : duration;
    const lo = amidah ? 0.2 * before : 0.1 * duration;
    const cand = stills.filter((s) => s.t1 - s.t0 >= 5 && s.t1 - s.t0 <= 40 && s.t0 >= lo && s.t1 <= before - 30);
    if (cand.length) {
      // the Shema still is usually the last short still well before Shemoneh Esrei
      const expT = amidah ? amidah.t0 * (sh.p0 / Math.max(1, (sections.find((s) => s.anchor === 'amidah') || sh).p0)) : null;
      const best = expT == null ? cand[cand.length - 1] : cand.reduce((a, b) => (Math.abs(b.t0 - expT) < Math.abs(a.t0 - expT) ? b : a));
      anchors.push({ key: 'shema', t0: best.t0, t1: best.t0 + 1, p0: sh.p0, p1: sh.p0 + 1, strength: 0.6 });
    }
  }
  const ta = sections.find((s) => s.anchor === 'tachanun');
  if (ta && amidah) {
    const cand = stills.filter((s) => s.t0 > amidah.t1 && s.t0 < amidah.t1 + 600 && s.t1 - s.t0 >= 15 && s.t1 - s.t0 <= 150);
    if (cand.length) {
      const pos = ta.p0 + 0.4 * (ta.p1 - ta.p0); // "Ledavid Eilecha" (head down) is ~40% into Tachanun
      anchors.push({ key: 'tachanun', t0: cand[0].t0, t1: cand[0].t1, p0: pos, p1: pos + 1, strength: 0.6 });
    }
  }
  return anchors.sort((a, b) => a.t0 - b.t0);
}

/**
 * input = {
 *   tefillah, startPoint, dateMs, tz,
 *   duration,            // seconds, active window length (mark times are relative to its start)
 *   markSec,             // seconds since start
 *   lineReturns: [sec], stills: [{t0,t1}] (all still runs >= 5 s), drifts: [{t0,t1}],
 *   timeline             // learned, from learnTimeline(); optional
 * }
 */
export function estimatePosition(input) {
  const { tefillah, markSec } = input;
  const duration = Math.max(1, input.duration || 1);
  const lines = input.lineReturns || [];
  const stills = (input.stills || []).slice().sort((a, b) => a.t0 - b.t0);
  const pauses = (input.drifts || []).concat(stills);
  const base = sectionsFor(tefillah, { startPoint: input.startPoint, dateMs: input.dateMs, tz: input.tz });
  if (!base.length) return null;
  const tl = input.timeline && input.timeline[tefillah];
  const readLetters = base.filter((s) => !s.still).reduce((a, s) => a + s.letters, 0);
  const stillTime = stills.filter((s) => s.t1 - s.t0 >= 150).reduce((a, s) => a + s.t1 - s.t0, 0);
  const secPerLetter = Math.max(1, duration - stillTime) / Math.max(1, readLetters);
  const sections = layout(base, { secPerLetter, amidahSec: (tl && tl.amidahSec) || 330 });
  const total = sections[sections.length - 1].p1;

  // knots: (time, position)
  const anchors = findAnchors({ stills, duration, sections });
  const knots = [{ t: 0, p: 0, s: 1 }];
  for (const a of anchors) { knots.push({ t: a.t0, p: a.p0, s: a.strength, key: a.key }); if (a.t1 - a.t0 > 2) knots.push({ t: a.t1, p: a.p1, s: a.strength, key: a.key }); }
  // learned personal timeline: typical fraction of the session at which a section's middle falls
  if (tl && tl.sections) {
    for (const s of sections) {
      const L = tl.sections[s.key];
      if (L && L.n >= 2) knots.push({ t: L.frac * duration, p: (s.p0 + s.p1) / 2, s: 0.4, key: 'learned:' + s.key });
    }
  }
  const endP = tl && tl.endFrac ? tl.endFrac * total : total;
  knots.push({ t: duration, p: endP, s: 0.5 });
  knots.sort((a, b) => a.t - b.t);
  // keep knots consistent: position must not go backwards (weaker knots give way)
  const clean = [];
  for (const k of knots) {
    while (clean.length && k.p < clean[clean.length - 1].p) {
      if (clean[clean.length - 1].s <= k.s) clean.pop(); else break;
    }
    if (!clean.length || k.p >= clean[clean.length - 1].p) clean.push(k);
  }

  // locate the mark between two knots
  let i = 0;
  while (i < clean.length - 2 && clean[i + 1].t <= markSec) i++;
  const A = clean[i], B = clean[Math.min(i + 1, clean.length - 1)];
  let f;
  const nLines = countIn(lines, A.t, B.t);
  const timeF = activeBetween(A.t, B.t, pauses) > 0 ? activeBetween(A.t, markSec, pauses) / activeBetween(A.t, B.t, pauses) : (markSec - A.t) / Math.max(1, B.t - A.t);
  if (nLines >= 8) {
    const lineF = countIn(lines, A.t, markSec) / nLines;
    f = 0.65 * lineF + 0.35 * timeF;
  } else f = timeF;
  f = Math.min(1, Math.max(0, f));
  const pos = A.p + f * (B.p - A.p);

  // uncertainty grows with distance (in position) from the nearest pin
  const dist = Math.min(Math.abs(pos - A.p) / Math.max(0.2, A.s), Math.abs(B.p - pos) / Math.max(0.2, B.s));
  const sigma = total * 0.025 + 0.3 * dist;
  const candidates = sections.map((s) => ({
    section: s.key, name: s.name,
    p: Math.max(0, normCdf((s.p1 - pos) / sigma) - normCdf((s.p0 - pos) / sigma)),
  }));
  const z = candidates.reduce((a, c) => a + c.p, 0) || 1;
  candidates.forEach((c) => { c.p = c.p / z; });
  candidates.sort((a, b) => b.p - a.p);
  const best = sections.find((s) => s.key === candidates[0].section);
  const within = (pos - best.p0) / Math.max(1, best.p1 - best.p0);
  const nParas = best.refs.length === 1 && /\d+-\d+$/.test(best.refs[0]) ? (() => {
    const m = best.refs[0].match(/(\d+)-(\d+)$/); return +m[2] - +m[1] + 1;
  })() : null;
  const conf = candidates[0].p;
  return {
    version: POSITION_VERSION,
    section: best.key,
    sectionName: best.name,
    paragraph: nParas ? Math.min(nParas - 1, Math.max(0, Math.floor(within * nParas))) : null,
    withinSection: Math.round(within * 100) / 100,
    refs: best.refs,
    confidence: Math.round(conf * 100) / 100,
    level: conf >= 0.6 ? 'Likely' : conf >= 0.35 ? 'Maybe' : 'Guess',
    candidates: candidates.slice(0, 4).map((c) => ({ section: c.section, name: c.name, p: Math.round(c.p * 100) / 100 })),
    anchors: anchors.map((a) => a.key),
  };
}

/**
 * Learn a personal timeline from confirmed marks.
 * confirmed: [{tefillah, section, markSec, duration, amidahSec?}]
 * returns { [tefillah]: { sections: {key: {frac, n}}, amidahSec } }
 */
export function learnTimeline(confirmed) {
  const out = {};
  const by = {};
  for (const c of confirmed) {
    if (!c || !c.tefillah || !c.section || !(c.duration > 0)) continue;
    const k = c.tefillah + '|' + c.section;
    (by[k] = by[k] || []).push(c.markSec / c.duration);
    const t = (out[c.tefillah] = out[c.tefillah] || { sections: {}, amidahList: [] });
    if (c.amidahSec) t.amidahList.push(c.amidahSec);
  }
  for (const [k, fr] of Object.entries(by)) {
    const [tef, sec] = k.split('|');
    fr.sort((a, b) => a - b);
    out[tef].sections[sec] = { frac: fr[Math.floor(fr.length / 2)], n: fr.length };
  }
  for (const t of Object.values(out)) {
    if (t.amidahList.length) { t.amidahList.sort((a, b) => a - b); t.amidahSec = t.amidahList[Math.floor(t.amidahList.length / 2)]; }
    delete t.amidahList;
  }
  return out;
}
