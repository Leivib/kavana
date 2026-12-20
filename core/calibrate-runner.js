// Runs raw samples through the pen's own measuring code (core/features.js).
import { KVFeatures } from './features.mjs';

export function runFeaturesFn(samples, featOpts = {}) {
  const seconds = [];
  const events = [];
  const f = KVFeatures(featOpts);
  f.onSecond = (r) => seconds.push({ e: r.e, pk: r.pk, f: r.f });
  f.onEvent = (e) => events.push({ kind: e.kind, t: e.t, a: e.a, b: e.b });
  for (const s of samples) f.push(s[0], s[1], s[2], s[3], s[4], s[5], s[6]);
  f.finish();
  return { seconds, events };
}
