// Node 24 treats `node --test worker/test/` as a module path, not a folder to scan, so it
// loads this file. It pulls in every *.test.mjs here so that exact command runs them all.
import { readdirSync } from 'node:fs';

for (const f of readdirSync(new URL('.', import.meta.url)).filter((n) => n.endsWith('.test.mjs')).sort()) {
  await import(new URL(f, import.meta.url));
}
