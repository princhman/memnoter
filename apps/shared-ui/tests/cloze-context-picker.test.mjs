// The picker against a note that changes under it, and chosen context through
// real key presses, in the app on the real Rust core.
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

// A cloze paragraph above a bullet list of clozes, then a fact and a formula.
// The first cloze shows the formula block, the listed one the fact.
async function openContextNote(engine) {
  const moduleId = await createModule(`Keys ${engine}`, ["Cells"], (fragment) => {
    const card = (value, id, context) => {
      const element = block(value);
      element.setAttribute("cardId", `${id}-${engine}`);
      element.setAttribute("clozeContext", { c1: context.map((name) => `${name}-${engine}`) });
      return element;
    };
    const fact = block("Fact");
    fact.setAttribute("cardId", `fact-${engine}`);
    const energy = block("Energy ");
    const math = new Y.XmlElement("inlineMath");
    const tex = new Y.XmlText();
    tex.insert(0, "E=mc^2");
    math.insert(0, [tex]);
    energy.insert(1, [math]);
    energy.setAttribute("cardId", `energy-${engine}`);
    const list = new Y.XmlElement("bulletList");
    list.insert(0, [card("{{Oslo}} is cold.", "oslo", ["fact"])].map((paragraph) => {
      const item = new Y.XmlElement("listItem");
      item.insert(0, [paragraph]);
      return item;
    }));
    fragment.insert(fragment.length, [card("{{Paris}} is a city.", "paris", ["energy"]), list, fact, energy]);
  });
  return openNote(moduleId, { engine });
}

// Each block's text with the ids of the blocks its cloze shows.
const chosen = (page) => page.evaluate(() => {
  const { doc } = document.querySelector(".tiptap").editor.state;
  const blocks = [];
  doc.descendants((node) => {
    if (node.isTextblock) blocks.push([node.textContent, node.attrs.clozeContext?.c1 ?? null, node.attrs.cardId]);
    return !node.isTextblock;
  });
  return blocks;
});

async function placeCaret(page, start) {
  await page.evaluate((start) => {
    const { editor } = document.querySelector(".tiptap");
    let at;
    editor.state.doc.descendants((node, pos) => { if (at === undefined && node.isTextblock && node.textContent.startsWith(start)) at = pos + 1; });
    editor.chain().focus().setTextSelection(at).run();
  }, start);
  // Focus lands a frame later.
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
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

  test(`${engine}: Alt+Down past a list of clozes keeps their context`, async () => {
    const page = await openContextNote(engine);
    try {
      const before = await chosen(page);
      await placeCaret(page, "{{Paris}}");
      await page.keyboard.press("Alt+ArrowDown");
      await page.waitForFunction(() => {
        const text = document.querySelector(".tiptap").editor.state.doc.textContent;
        return text.indexOf("{{Oslo}}") < text.indexOf("{{Paris}}");
      });
      assert.deepEqual((await chosen(page)).sort(), before.sort());
    } finally {
      await page.close();
    }
  });

  test(`${engine}: Backspace joining a chosen block that ends in a formula keeps it`, async () => {
    const page = await openContextNote(engine);
    try {
      await placeCaret(page, "Energy");
      await page.keyboard.press("Backspace");
      await page.waitForFunction(() => !document.querySelector(".tiptap").editor.state.doc.content.content.some((node) => node.textContent.startsWith("Energy")));
      const blocks = await chosen(page);
      const joined = blocks.find(([value]) => value.startsWith("Fact"));
      assert.match(joined[0], /^FactEnergy /);
      const paris = blocks.find(([value]) => value.startsWith("{{Paris}}"));
      assert.ok(paris[1].includes(joined[2]), "the first cloze no longer shows the joined block");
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
