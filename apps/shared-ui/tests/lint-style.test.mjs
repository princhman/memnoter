// The style check finds each rule's problem, and honours `lint-allow`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../scripts/lint-style.mjs", import.meta.url));

function lint(files) {
  const dir = mkdtempSync(join(tmpdir(), "lint-style-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    const { status, stderr } = spawnSync("node", [script], { cwd: dir, encoding: "utf8" });
    return { status, stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("each rule is reported with its file and line", () => {
  const { status, stderr } = lint({
    "a.ts": 'const a = "one \u2014 two";\nconst b = "Small \u00B7 25%";\n',
    "b.tsx": 'export const c = <div className="rounded-lg ring-1 ring-foreground/10" />;\n',
    "c.css": ".floating-surface {\n  border: 1px solid red;\n}\n.list {\n  border: 1px solid red;\n}\n",
    "d.tsx": 'const pill = "rounded-xl border border-current/10 bg-red-500/10";\n',
  });
  assert.equal(status, 1);
  assert.match(stderr, /a\.ts:1 {2}em-dash/);
  assert.match(stderr, /a\.ts:2 {2}middle-dot/);
  assert.match(stderr, /b\.tsx:1 {2}surface-outline/);
  assert.match(stderr, /c\.css:2 {2}surface-outline/);
  assert.match(stderr, /d\.tsx:1 {2}surface-outline/);
  // Only floating surfaces lose their outline.
  assert.doesNotMatch(stderr, /c\.css:5/);
});

test("clean files and allowed lines pass", () => {
  const { status, stderr } = lint({
    "a.ts": 'const a = "f(\u2022)"; // lint-allow: middle-dot\n',
    "c.css": ".floating-surface {\n  border: none;\n  border-top: 1px solid red;\n}\n.floating-surface input {\n  border: 1px solid red;\n}\n",
    "d.tsx": 'const header = "rounded-lg border-b border-0 px-3";\n',
  });
  assert.equal(status, 0, stderr);
});

test("surface outline shadows are rejected", () => {
  for (const shadow of [
    "inset 0 0 0 1px var(--surface-edge), 0 4px 16px black",
    "0 0 0 1px var(--surface-edge)",
    "inset 0 0 0 1px red",
    "inset 0 0 0 1px var(--surface-edge), 0 0 0 1px red",
  ]) {
    const rejected = lint({ "a.css": `.floating-surface { box-shadow: ${shadow}; }` });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /surface-outline/);
  }
});

test("app chrome uses accent tokens while document ink keeps its palette", () => {
  for (const color of ["blue", "violet", "purple"]) {
    const rejected = lint({ "apps/shared-ui/src/components/action.tsx": `<button className="hover:bg-${color}-600/40">Create</button>` });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /chrome-palette/);
  }
  const accepted = lint({
    "apps/shared-ui/src/components/action.tsx": '<button className="bg-primary text-primary-foreground">Create</button>',
    "apps/shared-ui/src/components/portable-drawing.tsx": 'const ink = [{ label: "Blue", value: "#2455DA" }, { label: "Purple", value: "#713AC7" }];',
    "apps/shared-ui/src/App.css": ':root { --primary: #432fc8; --highlight-blue: #2455da; }',
  });
  assert.equal(accepted.status, 0, accepted.stderr);
});

test("passive save confirmations are rejected without blocking pending, failed or recovery copy", () => {
  for (const [name, text] of [
    ["apps/shared-ui/src/components/status.tsx", '<p>Saved</p>'],
    ["apps/shared-ui/src/components/status.tsx", '<p>\n  Saved\n</p>'],
    ["apps/shared-ui/src/components/status.tsx", 'const message = "Saved to note";'],
    ["apps/ios/Sources/Status.swift", 'Text("Saved in answer")'],
    ["apps/apple-shared/Status.swift", 'status = "Draft saved on this iPad"'],
  ]) {
    const rejected = lint({ [name]: text });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /passive-success/);
  }
  const accepted = lint({
    "apps/shared-ui/src/components/status.tsx": 'const SavedImage = "Saved images"; const status = "Saving…"; const error = "Save failed"; const recovery = "Your saved quote is still available";',
    "apps/ios/Sources/Status.swift": 'Text("Unsaved changes")',
  });
  assert.equal(accepted.status, 0, accepted.stderr);
});
