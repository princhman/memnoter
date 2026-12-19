#!/usr/bin/env node
// Derives the on-device TeX package index from the desktop's pinned TeX Live
// manifest, so iPhone/iPad and desktop trust exactly the same archives.
// Run from apps/shared-ui after regenerating crates/memnoter-latex/manifest.json:
//   node scripts/pin-tex-packages.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const crate = fileURLToPath(new URL("../../../crates/memnoter-latex/", import.meta.url));
const output = fileURLToPath(new URL("../src/lib/latex/texlive-packages.json", import.meta.url));

/** Archives above this are not offered on a phone; Siglum's bundles cover the large font sets it supports. */
export const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
/** Files a TeX run can ask for by name. Docs, sources and scripts are never fetched for.
 * Virtual fonts are left out: a .vf ships in the same archive as its .tfm,
 * which is what a run asks for first. */
const RUNTIME = /\.(code\.tex|sty|cls|def|clo|fd|cfg|tex|ldf|bbx|cbx|lbx|dbx|bst|tfm|pfb|pfa|enc|map|otf|ttf|lua|dict|fontspec|cmap|sfd)$/;
// Platform binaries, installer metadata and collections never hold runtime files we can use.
const usable = name => !name.includes(".") && !/^(collection|scheme)-/.test(name) && !name.startsWith("00texlive");

/** The index as committed, derived only from the desktop's pinned files. */
export function pinTexPackages() {
  const manifest = JSON.parse(readFileSync(`${crate}manifest.json`, "utf8"));
  const index = JSON.parse(gunzipSync(readFileSync(`${crate}file-index.json.gz`)).toString("utf8"));

  const packages = {};
  const dependencies = {};
  for (const [name, value] of Object.entries(manifest.packages).sort(([a], [b]) => a < b ? -1 : 1)) {
    if (!usable(name) || value.size > MAX_ARCHIVE_BYTES) continue;
    packages[name] = [value.size, value.sha512, value.relocate ? 1 : 0];
  }
  for (const name of Object.keys(packages)) {
    const deps = manifest.packages[name].dependencies.filter(dep => dep in packages);
    if (deps.length) dependencies[name] = deps;
  }
  // Each package lists its files as "ext:stem,stem ext:stem", which keeps the
  // lazily loaded index near 2.5 MB instead of 5 MB.
  const files = new Map();
  for (const [file, providers] of Object.entries(index).sort(([a], [b]) => a < b ? -1 : 1)) {
    const match = RUNTIME.exec(file);
    if (!match || file.includes(",") || file.includes(" ") || file.includes(":")) continue;
    // Several archives can ship a file of the same name; take the smallest download.
    const best = [...new Set(providers)].filter(name => name in packages).sort((a, b) => packages[a][0] - packages[b][0] || (a < b ? -1 : 1))[0];
    if (!best) continue;
    const byExtension = files.get(best) ?? new Map();
    files.set(best, byExtension);
    const stems = byExtension.get(match[1]) ?? [];
    byExtension.set(match[1], stems);
    stems.push(file.slice(0, -match[1].length - 1));
  }
  for (const [name, byExtension] of files) packages[name].push([...byExtension].map(([extension, stems]) => `${extension}:${stems.join(",")}`).join(" "));
  for (const value of Object.values(packages)) if (value.length === 3) value.push("");
  return `${JSON.stringify({ snapshot: manifest.snapshot, mirrors: manifest.mirrors, maxArchiveBytes: MAX_ARCHIVE_BYTES, packages, dependencies })}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(output, pinTexPackages());
  console.log(`Wrote ${output}`);
}
