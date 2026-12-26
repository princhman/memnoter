// Builds the unpacked extension into dist/, or with --safari the Safari one into
// dist-safari/ (scripts/build-safari.sh wraps that in an app extension).
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

import { safariManifest } from "./safari-manifest.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const repo = `${root}/../..`;
const safari = process.argv.includes("--safari");
const out = `${root}/${safari ? "dist-safari" : "dist"}`;

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/icons`, { recursive: true });
const shared = { bundle: true, outdir: out, target: safari ? "safari17" : "chrome116", charset: "utf8", legalComments: "eof", absWorkingDir: root };
await build({ ...shared, format: "iife", entryPoints: { content: "src/content.ts", bubble: "src/bubble/bubble.ts" } });
// Safari runs the background as a script, not a module.
await build({ ...shared, format: safari ? "iife" : "esm", entryPoints: { background: "src/background.ts" } });
await build({ ...shared, format: "esm", entryPoints: { popup: "src/popup/popup.ts" } });
await build({ ...shared, entryPoints: { popup: "src/popup/popup.css" }, loader: { ".woff2": "file" }, assetNames: "fonts/[name]" });
await cp(`${root}/manifest.json`, `${out}/manifest.json`);
const manifest = JSON.parse(await readFile(`${out}/manifest.json`, "utf8"));
if (safari) await writeFile(`${out}/manifest.json`, JSON.stringify({ ...manifest, ...safariManifest(manifest) }, null, 2));
await cp(`${root}/src/popup/popup.html`, `${out}/popup.html`);
await cp(`${repo}/apps/desktop/icons/32x32.png`, `${out}/icons/32.png`);
await cp(`${repo}/apps/desktop/icons/128x128.png`, `${out}/icons/128.png`);
// The licences ask for their full text to travel with what is bundled.
const notices = [`${repo}/THIRD-PARTY-NOTICES/BROWSER-EXTENSION.txt`];
for (const [name, file] of [["@mozilla/readability", "LICENSE.md"], ["@fontsource-variable/inter", "LICENSE"], ["@fontsource-variable/dm-sans", "LICENSE"]]) {
  notices.push(`${root}/node_modules/${name}/${file}`);
}
await writeFile(`${out}/THIRD-PARTY-NOTICES.txt`, (await Promise.all(notices.map((path) => readFile(path, "utf8")))).join("\n\n"));
console.log(`Built ${out}`);
