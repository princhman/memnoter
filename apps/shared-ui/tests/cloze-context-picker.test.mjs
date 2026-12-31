// The picker against a note that changes under it, through the app on the real
// Rust core.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { createModule, openNote, savedBlocks, syncPeerEdit } from "./support/section-notes.mjs";

const block = (value) => {
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, value);
  paragraph.insert(0, [text]);
  return paragraph;
};

async function openPicker(engine) {
  const moduleId = await createModule(`Picker ${engine}`, ["Cells"], (fragment) => {
    const cloze = block("The powerhouse is the {{mitochondrion}}.");
    cloze.setAttribute("cardId", `card-${engine}`);
    fragment.insert(fragment.length, [cloze, block("First fact"), block("Second fact")]);
  });
  const page = await openNote(moduleId, { engine });
  await page.locator(".tiptap .cloze-text").click({ button: "right" });
  await page.getByText("Edit context", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit context" });
  return { moduleId, page, dialog, choice: (name) => dialog.locator("label").filter({ hasText: name }) };
}

const context = async (moduleId) => (await savedBlocks(moduleId)).join("\n").match(/clozeContext/g)?.length ?? 0;

for (const engine of ["Chromium", "WebKit"]) {
  test(`${engine}: choices survive an edit that arrives while the picker is open`, async () => {
    const { moduleId, page, dialog, choice } = await openPicker(engine);
    try {
      await choice("Second fact").click();
      await syncPeerEdit(page, moduleId, (fragment) => fragment.get(fragment.length - 2).get(0).insert(0, "Peer "), { persist: true });
      await choice("Peer First fact").waitFor();
      assert.equal(await choice("Second fact").locator("input").isChecked(), true);
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.querySelector(".tiptap").editor.state.doc.toJSON().content.some((node) => node.attrs?.clozeContext));
    } finally {
      await page.close();
    }
  });

  test(`${engine}: the picker says when a chosen block is removed under it`, async () => {
    const { moduleId, page, dialog, choice } = await openPicker(engine);
    try {
      await choice("Second fact").click();
      await syncPeerEdit(page, moduleId, (fragment) => fragment.delete(fragment.length - 1, 1));
      await dialog.getByRole("alert").filter({ hasText: "removed" }).waitFor();
      assert.equal(await dialog.isVisible(), true);
    } finally {
      await page.close();
    }
  });
}
