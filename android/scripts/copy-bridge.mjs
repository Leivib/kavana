// Copies bridge/ble-capacitor.js into the web app as web/gen/ble-capacitor.js, so the
// Android app's WebView can load it. web/gen/ is generated (git-ignored) output.
import { mkdirSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "bridge", "ble-capacitor.js");
const destDir = join(here, "..", "..", "web", "gen");
if (!existsSync(join(here, "..", "..", "web"))) {
  console.warn("copy-bridge: ../web does not exist yet, skipping");
  process.exit(0);
}
mkdirSync(destDir, { recursive: true });
copyFileSync(src, join(destDir, "ble-capacitor.js"));
console.log("copy-bridge: wrote web/gen/ble-capacitor.js");
