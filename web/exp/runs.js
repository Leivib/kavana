// Experiments only: saved test runs live in their own localStorage key. Never touches
// the app's database or the pen.
import { tally } from './match.js';

const KEY = 'kv_exp_runs';

export function loadRuns() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function saveAll(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; }
}

/** Adds a run. Returns false when the phone had no room to save it. */
export function addRun(run) {
  const list = loadRuns();
  list.push({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...run });
  return saveAll(list);
}

export function deleteRun(id) {
  saveAll(loadRuns().filter((r) => r.id !== id));
}

/** Score across all saved runs of one kind ('audio' | 'camera' | 'both'). */
export function scoreOf(kind) {
  return tally(loadRuns().filter((r) => r.kind === kind).flatMap((r) => r.taps || []));
}

export function scoreText(t) {
  if (!t.n) return 'No answers yet';
  return `Right ${t.right} of ${t.n} time${t.n === 1 ? '' : 's'} (${t.pct}%)${t.n < 30 ? ' · too few answers to judge yet' : ''}`;
}

// A run in progress is kept after every answer, so it survives Chrome closing the page.
const DRAFT = 'kv_exp_draft';
export function saveDraft(run) { try { localStorage.setItem(DRAFT, JSON.stringify(run)); } catch { /* ignore */ } }
export function clearDraft() { try { localStorage.removeItem(DRAFT); } catch { /* ignore */ } }
/** A run cut off last time (page closed mid-run) is saved now. Returns true if one was found. */
export function recoverDraft() {
  let r = null;
  try { r = JSON.parse(localStorage.getItem(DRAFT) || 'null'); } catch { /* ignore */ }
  clearDraft();
  if (r && (r.taps?.length || r.durationSec >= 30)) { r.cutOff = true; addRun(r); return true; }
  return false;
}

export function exportRuns() {
  const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), runs: loadRuns() }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const d = new Date();
  a.download = `kavana-experiments-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
