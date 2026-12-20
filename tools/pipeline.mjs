// Run raw samples through the SAME measuring code the pen runs, then encode
// them exactly like the pen stores them. Used by tests, replay and tuning.
import { encodeSession, decodeChunks } from '../core/format.js';

export { runFeaturesFn as runFeatures } from '../core/calibrate-runner.js';
import { runFeaturesFn as runFeatures } from '../core/calibrate-runner.js';

export function samplesToDecoded(samples, featOpts, { sum = 1 } = {}) {
  const { seconds, events } = runFeatures(samples, featOpts);
  const bytes = encodeSession(seconds, events, { sum });
  return { bytes, decoded: decodeChunks([bytes], { sum }) };
}
