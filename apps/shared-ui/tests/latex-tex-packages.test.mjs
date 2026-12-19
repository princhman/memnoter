import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TexPackageFetcher, readTar, runtimePath, sha512 } from "../src/lib/latex/tex-packages.ts";
import { pinTexPackages } from "../scripts/pin-tex-packages.mjs";

const encoder = new TextEncoder();
function tar(entries) {
  const blocks = [];
  for (const { path, body = "", type = "0" } of entries) {
    const bytes = encoder.encode(body);
    const header = new Uint8Array(512);
    header.set(encoder.encode(path), 0);
    header.set(encoder.encode(bytes.length.toString(8).padStart(11, "0")), 124);
    header[156] = type.charCodeAt(0);
    header.set(encoder.encode("ustar\0"), 257);
    blocks.push(header, bytes, new Uint8Array((512 - bytes.length % 512) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0));
  let offset = 0;
  for (const block of blocks) { out.set(block, offset); offset += block.length; }
  return out;
}

async function fixture(archives, { files = {}, dependencies = {} } = {}) {
  const packages = {};
  for (const [name, bytes] of Object.entries(archives)) packages[name] = [bytes.length, await sha512(bytes), 1, files[name] ?? ""];
  return { snapshot: "fixture", mirrors: ["https://mirror.invalid/tlnet"], maxArchiveBytes: 1 << 20, packages, dependencies };
}
function memoryStore() {
  const entries = new Map();
  return { entries, get: async key => entries.get(key), put: async (key, bytes) => { entries.set(key, bytes); } };
}

test("the device package index is the desktop's pinned TeX Live snapshot, and iOS asks the same mirrors", () => {
  const committed = readFileSync(new URL("../src/lib/latex/texlive-packages.json", import.meta.url), "utf8");
  assert.equal(committed, pinTexPackages(), "run node scripts/pin-tex-packages.mjs after changing the desktop manifest");
  const index = JSON.parse(committed);
  const desktop = JSON.parse(readFileSync(new URL("../../../crates/memnoter-latex/manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(index.mirrors, desktop.mirrors);
  for (const name of ["xcolor", "pgf", "enumitem", "tcolorbox", "beamer"]) {
    assert.deepEqual(index.packages[name].slice(0, 2), [desktop.packages[name].size, desktop.packages[name].sha512]);
  }
  const swift = readFileSync(new URL("../../ios/Sources/TexArchives.swift", import.meta.url), "utf8");
  assert.deepEqual([...swift.matchAll(/"(https:\/\/[^"]+)"/g)].map(match => match[1]), desktop.mirrors);
});

test("a missing package is mounted from its verified archive, reused offline and never overrides bundled files", async () => {
  const archives = {
    widgets: tar([
      { path: "tex/latex/widgets/", type: "5" },
      { path: "tex/latex/widgets/widgets.sty", body: "\\RequirePackage{helper}\\ProvidesPackage{widgets}" },
      { path: "tex/latex/widgets/graphicx.sty", body: "an older copy" },
      { path: "tex/latex/widgets/alias.sty", type: "2" },
      { path: "doc/latex/widgets/README", body: "docs" },
      { path: "tlpkg/tlpobj/widgets.tlpobj", body: "meta" },
    ]),
    helper: tar([{ path: "tex/latex/helper/helper.sty", body: "\\ProvidesPackage{helper}" }]),
    graphics: tar([{ path: "tex/latex/graphics/graphicx.sty", body: "never fetched" }]),
    deep: tar([{ path: "tex/latex/deep/deep.sty", body: "needed by a bundled package" }]),
  };
  const index = await fixture(archives, {
    files: { widgets: "sty:widgets,graphicx", helper: "sty:helper", graphics: "sty:graphicx", deep: "sty:deep" },
    dependencies: { widgets: ["helper", "graphics"], graphics: ["deep"] },
  });
  const requested = [];
  const bundledDependencies = [];
  const store = memoryStore();
  const options = {
    index: async () => index,
    unxz: async bytes => bytes,
    store,
    bundledFile: name => name === "graphicx.sty",
    bundledPackage: name => { bundledDependencies.push(name); return name === "graphics"; },
  };
  const online = new TexPackageFetcher({ ...options, transport: async (name, mirrors) => { requested.push([name, mirrors]); return archives[name]; } });

  assert.equal(await online.lookupPackageForFile("widgets.sty"), "widgets");
  const result = await online.fetchPackage("widgets");
  assert.deepEqual([...result.files.keys()].sort(), [
    "/texlive/texmf-dist/tex/latex/deep/deep.sty",
    "/texlive/texmf-dist/tex/latex/helper/helper.sty",
    "/texlive/texmf-dist/tex/latex/widgets/widgets.sty",
  ]);
  // Only package names are requested, and only from the pinned mirrors.
  assert.deepEqual(requested, [["widgets", index.mirrors], ["helper", index.mirrors], ["deep", index.mirrors]]);
  // The caller hears about bundled dependencies so it can load those bundles with the first run.
  assert.deepEqual(bundledDependencies, ["helper", "graphics", "deep"]);
  assert.deepEqual(Object.keys(online.getCachedFiles()).sort(), [...result.files.keys()].sort());
  assert.equal(await online.fetchPackage("widgets", { tlYear: 2024 }), null);

  const offline = new TexPackageFetcher({ ...options, transport: async () => { throw new Error("offline"); } });
  const batch = await offline.batchFetchPackages(["widgets"]);
  assert.deepEqual(batch, { fetched: ["widgets"], failed: [], skipped: [] });
  assert.equal(new TextDecoder().decode(offline.getCachedFiles()["/texlive/texmf-dist/tex/latex/widgets/widgets.sty"]), "\\RequirePackage{helper}\\ProvidesPackage{widgets}");
});

test("tampered archives are rejected, also when they come from the cache", async () => {
  const good = tar([{ path: "tex/latex/widgets/widgets.sty", body: "good" }]);
  const bad = tar([{ path: "tex/latex/widgets/widgets.sty", body: "evil" }]);
  const index = await fixture({ widgets: good }, { files: { widgets: "sty:widgets" } });
  const store = memoryStore();
  const tampered = new TexPackageFetcher({ index: async () => index, unxz: async bytes => bytes, store, transport: async () => bad });
  assert.equal(await tampered.fetchPackage("widgets.sty"), null);
  assert.equal(store.entries.size, 0);
  assert.match(tampered.takeFailures()[0], /widgets: The download of TeX package widgets did not match TeX Live/);
  assert.deepEqual(tampered.takeFailures(), []);

  for (const key of [...store.entries.keys(), `widgets-${index.packages.widgets[1].slice(0, 32)}.tar.xz`]) store.entries.set(key, bad);
  const repaired = new TexPackageFetcher({ index: async () => index, unxz: async bytes => bytes, store, transport: async () => good });
  const result = await repaired.fetchPackage("widgets");
  assert.equal(new TextDecoder().decode(result.files.get("/texlive/texmf-dist/tex/latex/widgets/widgets.sty")), "good");
});

test("archive members cannot escape the TeX tree or install formats", () => {
  assert.equal(runtimePath("tex/latex/a/a.sty", true), "/texlive/texmf-dist/tex/latex/a/a.sty");
  assert.equal(runtimePath("texmf-dist/fonts/tfm/a/a.tfm", false), "/texlive/texmf-dist/fonts/tfm/a/a.tfm");
  assert.equal(runtimePath("bin/x86_64-linux/a", false), null);
  assert.equal(runtimePath("scripts/a/a.lua", true), null);
  for (const path of ["../tex/a.sty", "tex/latex/../../a.sty", "/tex/a.sty", "tex//a.sty"]) assert.throws(() => runtimePath(path, true), /Unsafe path/);
  assert.throws(() => runtimePath("tex/latex/a/a.fmt", true), /formats/);
  assert.throws(() => readTar(tar([{ path: "tex/latex/a/dev", type: "3" }])), /Unsupported entry/);
  const long = `tex/latex/${"x".repeat(120)}/a.sty`;
  const archive = tar([{ path: "././@LongLink", type: "L", body: long }, { path: "truncated", body: "x" }]);
  assert.deepEqual(readTar(archive).map(file => file.path), [long]);
});

test("a bad mirror falls back, and cancellation leaves the next compile empty", async () => {
  const archive = tar([{ path: "tex/latex/test/test.sty", body: "ok" }]);
  const index = await fixture({ test: archive, helper: archive }, { dependencies: { test: ["helper"] } });
  index.mirrors = ["first", "second"];
  const controller = new AbortController();
  const requests = [];
  const fetcher = new TexPackageFetcher({
    index: async () => index, unxz: async bytes => bytes,
    transport: async (name, [mirror], limit, signal) => {
      requests.push([name, mirror]);
      assert.equal(signal, controller.signal);
      if (name === "helper") controller.abort();
      return mirror === "first" ? new Uint8Array(limit) : archive;
    },
  });
  fetcher.beginCompile(controller.signal);
  await assert.rejects(fetcher.fetchPackage("test"), { name: "AbortError" });
  assert.deepEqual(requests, [["test", "first"], ["test", "second"], ["helper", "first"]]);
  assert.equal(fetcher.getMountedFiles().length, 1);
  fetcher.beginCompile(new AbortController().signal);
  assert.deepEqual(fetcher.getMountedFiles(), []);
  assert.deepEqual(fetcher.takeFailures(), []);
});
