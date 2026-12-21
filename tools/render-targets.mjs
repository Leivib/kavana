#!/usr/bin/env node
// Turn the design target files (design/target/*.dc.html, made in the Design canvas) into plain
// HTML pages, filling in their {{t.*}} colours from each file's own theme table, so they can be
// opened side by side with the app. Output: web/_targets/<Name>.html (gitignored, for checking).
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'design/target');
const out = join(root, 'web/_targets');
mkdirSync(out, { recursive: true });

for (const f of readdirSync(src).filter((x) => x.endsWith('.dc.html'))) {
  const html = readFileSync(join(src, f), 'utf8');
  const light = f.startsWith('Light');
  const table = html.match(new RegExp(`const ${light ? 'light' : 'dark'} = (\\{[^;]*\\});`))[1];
  const t = Function(`return ${table}`)();
  const helmet = (html.match(/<helmet>([\s\S]*?)<\/helmet>/) || [])[1] || '';
  let body = (html.match(/<\/helmet>([\s\S]*?)<\/x-dc>/) || [])[1] || '';
  body = body.replace(/\{\{t\.(\w+)\}\}/g, (_, k) => t[k] ?? '');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=390">${helmet}<style>html,body{margin:0;background:#000}</style></head><body>${body}</body></html>`;
  writeFileSync(join(out, f.replace('.dc.html', '.html')), page);
}
console.log('rendered targets to web/_targets/');
