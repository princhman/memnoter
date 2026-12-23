// Builds the unpacked extension into dist/.
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const repo = `${root}/../..`;
const out = `${root}/dist`;

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/icons`, { recursive: true });
const shared = { bundle: true, outdir: out, target: "chrome116", charset: "utf8", legalComments: "eof", absWorkingDir: root };
await build({ ...shared, format: "iife", entryPoints: { content: "src/content.ts" } });
await build({
  ...shared,
  format: "esm",
  entryPoints: { background: "src/background.ts", popup: "src/popup/popup.ts" },
});
await build({ ...shared, entryPoints: { popup: "src/popup/popup.css" }, loader: { ".woff2": "file" }, assetNames: "fonts/[name]" });
await cp(`${root}/manifest.json`, `${out}/manifest.json`);
await cp(`${root}/src/popup/popup.html`, `${out}/popup.html`);
await cp(`${repo}/apps/desktop/icons/32x32.png`, `${out}/icons/32.png`);
await cp(`${repo}/apps/desktop/icons/128x128.png`, `${out}/icons/128.png`);
await cp(`${repo}/THIRD-PARTY-NOTICES/BROWSER-EXTENSION.txt`, `${out}/THIRD-PARTY-NOTICES.txt`);
JSON.parse(await readFile(`${out}/manifest.json`, "utf8"));
console.log(`Built ${out}`);
