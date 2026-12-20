// Cloudflare Worker entry point. Wires the shared logic in core/ into the API (app.js).
// wrangler bundles these core/ imports into the deployed worker.
import { processPenItems } from '../../core/process.js';
import { decodeChunks } from '../../core/format.js';
import { fixClock } from '../../core/sessions.js';
import { estimatePosition, learnTimeline } from '../../core/position.js';
import { DEFAULT_START, TEFILLOS } from '../../core/siddur.js';
import { parseOldCsv } from './csv.js';
import { handle } from './app.js';

export const core = {
  processPenItems,
  decodeChunks,
  fixClock,
  estimatePosition,
  learnTimeline,
  DEFAULT_START,
  TEFILLOS,
  parseOldCsv,
};

export default {
  fetch(request, env) {
    return handle(request, env, core);
  },
};
