import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { safariManifest } from "../scripts/safari-manifest.mjs";

test("Safari's manifest keeps Chrome's permissions and runs the background as a script", async () => {
  const chrome = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const safari = JSON.parse(JSON.stringify({ ...chrome, ...safariManifest(chrome) }));
  assert.deepEqual(safari.background, { scripts: ["background.js"], persistent: false });
  assert.equal(safari.minimum_chrome_version, undefined);
  for (const key of ["permissions", "host_permissions", "action", "content_scripts"]) {
    assert.deepEqual(safari[key], chrome[key], key);
  }
});
