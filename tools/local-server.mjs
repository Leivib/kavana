#!/usr/bin/env node
// Run the whole app on this computer, no Cloudflare needed:
//   node tools/local-server.mjs            -> http://localhost:8790  (app)  and  /api (backend)
// The backend is the real worker code with an in-memory SQLite database (lost when stopped).
// Key: "local-test-key". For trying things out only; your real data lives on Cloudflare.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../worker/src/index.js';
import { FakeD1 } from '../worker/test/helpers/fake-d1.mjs';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const web = join(root, 'web');
const env = { DB: new FakeD1(), KAVANA_KEY: process.env.KAVANA_KEY || 'local-test-key' };
const port = Number(process.env.PORT || 8790);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.sql': 'text/plain' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    const body = ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : await new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });
    const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body }), env);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^([\\/])+/, '');
  if (!p || p.endsWith('/') || p.endsWith('\\')) p += 'index.html';
  const file = join(web, p);
  if (!file.startsWith(web)) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(port, () => console.log(`Kavana running at http://localhost:${port}  (API: http://localhost:${port}/api, key: ${env.KAVANA_KEY})`));
