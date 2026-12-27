import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SHORTCUTS, action, bindsInJS, formatKeys, matchesShortcut } from "../src/lib/shortcuts.ts";
import { reviewCardKey } from "../src/lib/review-keys.ts";

test("shortcut hints use consistent Apple and Windows/Linux notation", () => {
  for (const [keys, apple, other] of [
    ["Mod-Alt-s", "⌘⌥S", "Ctrl+Alt+S"],
    ["Mod-Shift-c", "⌘⇧C", "Ctrl+Shift+C"],
    ["Mod-,", "⌘,", "Ctrl+,"],
    ["Mod-Alt-[", "⌘⌥[", "Ctrl+Alt+["],
  ]) {
    assert.equal(formatKeys(keys, true), apple);
    assert.equal(formatKeys(keys, false), other);
  }
});

test("app shortcuts accept hardware Command and Control and reject extra modifiers", () => {
  const event = { key: "d", code: "KeyD", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(matchesShortcut(event, action("sidebar.toggle").keys), true);
  assert.equal(matchesShortcut({ ...event, metaKey: false, ctrlKey: true }, action("sidebar.toggle").keys), true);
  assert.equal(matchesShortcut({ ...event, altKey: true }, action("sidebar.toggle").keys), false);
  assert.equal(bindsInJS(action("sidebar.toggle"), true), false);
  assert.equal(bindsInJS(action("sidebar.toggle"), false), true);
  assert.equal(bindsInJS(action("module.new"), false), true);
  assert.equal(bindsInJS(action("settings.open"), false), true);
  assert.equal(bindsInJS(action("palette.open"), true), true);
});

// This is an independent cross-language contract: a Rust-only rename or
// accelerator change must fail even when each side still compiles on its own.
test("Rust menu dispatch IDs and accelerators match the shared action table", () => {
  const rust = readFileSync(new URL("../../desktop/src/menu.rs", import.meta.url), "utf8");
  const constants = new Map();
  for (const match of rust.matchAll(/const (\w+): \(&str, &str, &str\) = \("([^"]+)", "[^"]+", "([^"]+)"\);/g)) {
    constants.set(match[1], { id: match[2], accelerator: match[3] });
  }
  for (const match of rust.matchAll(/const (\w+): &str = "([^"]+)";/g)) constants.set(match[1], { id: match[2], accelerator: "" });
  const custom = rust.match(/const CUSTOM_ITEMS:[^=]+ = \[([\s\S]*?)\];/)[1];
  const native = custom.split(",").map((part) => part.trim()).filter(Boolean).map((name) => {
    const entry = constants.get(name.replace(/\.0$/, ""));
    assert.ok(entry, `unrecognized Rust custom menu item: ${name}`);
    return entry;
  });
  const expected = SHORTCUTS.filter((entry) => entry.menuId).map((entry) => ({
    id: entry.menuId,
    accelerator: entry.keys.split("-").map((key) => key === "Mod" ? "CmdOrCtrl" : key.length === 1 ? key.toUpperCase() : key).join("+"),
  }));
  assert.deepEqual(native.sort((a, b) => a.id.localeCompare(b.id)), expected.sort((a, b) => a.id.localeCompare(b.id)));
});


test("PDF actions accept their public bindings with the shared pane/fullscreen toggle binding", () => {
  for (const [id, key, shiftKey, altKey = false] of [
    ["pdf.toggle-pane", "d", true],
    ["pdf.open-beside", "o", false, true],
    ["pdf.open-fullscreen", "o", true],
    ["pdf.select-region", "x", true],
    ["pdf.quote.insert", "Enter", false],
  ]) {
    for (const modifiers of [{ metaKey: true, ctrlKey: false }, { metaKey: false, ctrlKey: true }]) {
      const event = { key, code: key === "Enter" ? "Enter" : `Key${key.toUpperCase()}`, altKey, shiftKey, ...modifiers };
      assert.deepEqual(SHORTCUTS.filter(entry => entry.keys && matchesShortcut(event, entry.keys)).map(entry => entry.id), [id]);
    }
  }
});

test("review card keys follow the typed symbol or number on any keyboard layout", () => {
  const press = (key, code, held = {}) => reviewCardKey({ key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held });
  const suspend = { action: "suspend" };
  assert.deepEqual(press("@", "Digit2", { shiftKey: true }), suspend);
  assert.deepEqual(press("!", "Digit1", { shiftKey: true }), suspend);
  // AltGr reports Control and Alt on Windows.
  assert.deepEqual(press("@", "Digit0", { ctrlKey: true, altKey: true }), suspend);
  // German: the minus is where US keyboards have the slash.
  assert.deepEqual(press("-", "Slash"), { action: "bury" });
  // French: the 3 key types a quote unshifted.
  assert.deepEqual(press('"', "Digit3", { ctrlKey: true }), { flag: 3 });
  assert.deepEqual(press("7", "Numpad7", { metaKey: true }), { flag: 7 });
  for (const [key, code, held] of [
    ["3", "Digit3", {}], ["-", "Minus", { ctrlKey: true }], ["8", "Digit8", { ctrlKey: true }],
    ["1", "Digit1", { metaKey: true, shiftKey: true }], ["@", "Digit2", { metaKey: true, shiftKey: true }],
  ]) assert.equal(press(key, code, held), null, `${JSON.stringify(held)} ${key}`);
});
