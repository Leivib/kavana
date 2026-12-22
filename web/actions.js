// Things several screens trigger: syncing the pen, uploading the phone's queue.
import { store, mergeIngest, refresh, changed } from './store.js';
import { syncPen, uploadQueued } from './pen.js';
import { configured } from './api.js';
import * as core from './core.js';
import { banner, toast, TNAME, timeRange, ok } from './ui.js';

let busy = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Raw counts next to final numbers, for the after-sync summary. Missing counts stay null. */
export function syncCounts(detected) {
  if (!detected) return null;
  const raw = detected.raw || {};
  const n = (v) => (ok(v) ? v : null);
  const len = (x) => (Array.isArray(x) ? x.length : null);
  // core/detect.js names first, older names second
  return {
    spikes: n(raw.spikesSeen ?? raw.spikes),
    taps: n(raw.tapsAccepted),
    marks: n(raw.marks) ?? len(detected.marks),
    seen: n(raw.sweepsSeen ?? raw.reversals),
    rejected: n(raw.linesRejected),
    lines: n(raw.linesCounted) ?? len(detected.lineReturns),
  };
}

function summariesFromSessions(sessions) {
  return sessions.map((s) => ({
    sessionId: String(s.id),
    label: `${TNAME[String(s.tefillah).toLowerCase()] || 'Recording'}${ok(s.startMs) ? ' · ' + timeRange(s.startMs, s.endMs) : ''}`,
    counts: syncCounts(s.detected || s.detect), // the phone's answer keeps the raw counts in s.detect
  }));
}

function summariesFromRaw(items) {
  const res = core.preview(items.map((it) => ({ meta: it.meta, chunksB64: it.chunksB64, hello: it.hello, phoneNowMs: it.phoneNowMs })), store.state.settings);
  if (res?.sessions?.length) {
    return res.sessions.map((s) => ({
      sessionId: null,
      label: `${TNAME[String(s.tefillah).toLowerCase()] || 'Recording'}${ok(s.startMs) ? ' · ' + timeRange(s.startMs, s.endMs) : ''} (on this phone)`,
      focusPct: s.metrics?.focusPct ?? null,
      counts: syncCounts({ raw: s.raw, marks: s.marks, lineReturns: null }),
    }));
  }
  return items.map(() => ({ sessionId: null, label: 'Recording saved on this phone', counts: null }));
}

export async function runSync() {
  if (busy) return;
  busy = true;
  try {
    if (store.demo && localStorage.getItem('kv_sample') === '1') {
      toast('Sample week is on. Turn it off at the top of the screen to sync your pen.', 5000);
      return;
    }
    if (store.demo) {
      banner('Connecting to the pen… (demo)');
      await sleep(700);
      banner('Getting recording 1 of 1… (demo)');
      await sleep(700);
      const res = store.makeDemoSync();
      mergeIngest(res);
      store.demoPen.lastSync = Date.now();
      store.lastSync = { sessionIds: res.sessions.map((s) => String(s.id)), summaries: summariesFromSessions(res.sessions), offline: false, saved: 1 };
      location.hash = '#/sync';
      return;
    }
    const r = await syncPen((msg) => banner(msg));
    const bat = r.hello?.bat, cap = r.hello?.cap;
    const penLine = [ok(bat) ? `Pen battery ${bat}%` : null, ok(cap) ? `room for about ${Math.max(1, Math.round(cap / 60))} hours` : null].filter(Boolean).join(', ');
    let res = null;
    let offline = false;
    let why = '';
    banner('Working out your davening…');
    try { res = await uploadQueued(); } catch (e) {
      offline = true;
      console.warn(e);
      why = `The recording is saved on this phone, but it could not be worked out yet (${e.message}). It will try again next time.`;
    }
    if (res) {
      mergeIngest(res);
      await refresh();
    }
    if (r.saved.length && res && !res.sessions?.length && (res.dropped || 0) > 0) {
      // synced fine, but every recording was too short (or only stillness) to count
      toast(`Synced. ${res.dropped === 1 ? 'That recording was' : `Those ${res.dropped} recordings were`} too short (under 2 minutes) or had no pointing, so ${res.dropped === 1 ? "it isn't" : "they aren't"} shown. A quick button test doesn't count; point along lines for 3+ minutes to see one.${penLine ? ' ' + penLine + '.' : ''}`, 9000);
      changed();
      return;
    }
    if (!r.saved.length && !res?.sessions?.length) {
      toast(`${r.stillRecording ? 'The pen is still recording. Nothing finished to sync yet.' : 'All synced. Nothing new on the pen.'}${penLine ? ' ' + penLine + '.' : ''}`, 5000);
      changed();
      return;
    }
    store.lastSync = res?.sessions?.length
      ? { sessionIds: res.sessions.map((s) => String(s.id)), summaries: summariesFromSessions(res.sessions), offline: false, saved: r.saved.length }
      : { sessionIds: [], summaries: summariesFromRaw(r.saved), offline, why, saved: r.saved.length };
    location.hash = '#/sync';
    if (penLine) toast(`Synced. ${penLine}.`, 5000);
  } catch (e) {
    toast(e.message || String(e), 6500);
  } finally {
    banner('');
    busy = false;
  }
}

/** Quietly uploads anything saved on the phone but not yet on the server. */
export async function flushQueue() {
  if (store.demo || !configured()) return;
  try {
    const res = await uploadQueued();
    if (res?.uploaded) {
      mergeIngest(res);
      await refresh();
      toast(`Worked out ${res.uploaded} recording${res.uploaded > 1 ? 's' : ''} saved on this phone.`);
    }
  } catch (e) {
    console.warn('upload later', e);
  }
}
