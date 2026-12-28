import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Y from "yjs";
import { waitForEditorSelection } from "./support/browser.mjs";
import {
  archive, call, course, createModule, focusFromHeadingToolbar, focusMiddleSection, openNote, savedBlocks, selectAcrossHiddenSections, syncPeerEdit,
} from "./support/section-notes.mjs";

test("a list shortcut cannot join across the focused edge, while a programmatic join reveals it", async () => {
  const moduleId = await createModule("List join", ["Before", "Middle", "After"], fragment => {
    const list = new Y.XmlElement("bulletList");
    const item = new Y.XmlElement("listItem");
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    text.insert(0, "Hidden list");
    paragraph.insert(0, [text]);
    item.insert(0, [paragraph]);
    list.insert(0, [item]);
    fragment.insert(2, [list]);
  });
  const page = await openNote(moduleId);
  try {
    const editor = page.locator(".tiptap");
    const hiddenList = editor.locator(":scope > ul").first();
    await editor.locator(":scope > h1").first().click();
    // A selection transaction after hover must leave the toolbar on Middle.
    await focusFromHeadingToolbar(page, 1, () => editor.evaluate(selectAcrossHiddenSections));
    await page.keyboard.press("Meta+Shift+8");
    assert.deepEqual(await hiddenList.locator("li").allTextContents(), ["Hidden list"]);
    await editor.locator(":scope > h1.section-focus-start").waitFor();

    await editor.evaluate(({ editor }) => editor.commands.toggleBulletList());
    await hiddenList.waitFor();
    assert.deepEqual(await hiddenList.locator("li").allTextContents(), ["Hidden list", "Middle", "Notes for Middle."]);
    assert.equal(await editor.locator(":scope > h1.section-focus-start").count(), 0);
  } finally {
    await page.close();
  }
});

test("typing, cut and Markdown paste act on the clamped selection and keep hidden text", async () => {
  const moduleId = await createModule("Input boundary", ["Before", "Middle", "After"]);
  const page = await openNote(moduleId);
  try {
    const editor = page.locator(".tiptap");
    const snapshot = () => editor.evaluate(({ editor }) => editor.getJSON().content);
    const before = await snapshot();
    for (const type of ["typing", "cut", "paste"]) {
      await focusMiddleSection(page);
      await editor.evaluate(selectAcrossHiddenSections);
      if (type === "typing") {
        await page.keyboard.insertText("Replacement");
      } else {
        await editor.evaluate((node, type) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", "# Markdown heading\n\n- list item");
          node.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
        }, type);
      }
      const after = await snapshot();
      assert.deepEqual(after.slice(0, 2), before.slice(0, 2), type);
      assert.deepEqual(after.slice(-2), before.slice(-2), type);
      assert.notDeepEqual(after, before, type);
      await page.keyboard.press("Meta+z");
      assert.deepEqual(await snapshot(), before, `undo ${type}`);
      await editor.evaluate(({ editor }) => editor.commands.showDocument());
    }
  } finally {
    await page.close();
  }
});

test("section focus rejects an escaped native composition and its hidden edits before Yjs", async () => {
  const moduleId = await createModule("Composition", ["Before", "Middle", "After"]);
  const page = await openNote(moduleId);
  try {
    await focusMiddleSection(page);
    const editor = page.locator(".tiptap");
    const snapshot = () => editor.evaluate(({ editor }) => {
      const collaboration = editor.extensionManager.extensions.find(ext => ext.name === "collaboration");
      return {
        content: editor.getJSON(),
        shared: collaboration.options.document.getXmlFragment("default").toJSON(),
      };
    });
    const before = await snapshot();
    const cancelled = await editor.evaluate(node => {
      const { editor } = node;
      const start = editor.view.domAtPos(1);
      const end = editor.view.domAtPos(editor.state.doc.content.size - 1);
      // Native composition can start before PM observes a DOM selection change.
      getSelection().setBaseAndExtent(start.node, start.offset, end.node, end.offset);
      const cancelled = !node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, cancelable: true }));
      editor.view.focus();
      node.querySelector("p").firstChild.appendData(" escaped");
      return cancelled;
    });
    assert.equal(cancelled, true);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(await snapshot(), before);
  } finally {
    await page.close();
  }
});

test("undo and redo reveal edits in a hidden chapter", async () => {
  const moduleId = await createModule("History", ["Before", "Middle", "After"]);
  const page = await openNote(moduleId, { sections: true });
  try {
    const after = page.locator(".tiptap > p").filter({ hasText: "Notes for After." });
    await after.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited");
    const focusBefore = async () => {
      await page.getByRole("list", { name: "Sections of History" })
        .getByRole("button", { name: "1 Before", exact: true }).click();
      await page.locator(".tiptap > p").filter({ hasText: "Notes for Before." }).click();
      await after.waitFor({ state: "hidden" });
    };
    await focusBefore();
    await page.keyboard.press("Meta+z");
    await after.waitFor({ timeout: 3000 });
    assert.equal(await after.textContent(), "Notes for After.");
    await focusBefore();
    await page.keyboard.press("Meta+Shift+z");
    await after.waitFor({ timeout: 3000 });
    assert.equal(await after.textContent(), "Notes for After. Edited");
  } finally {
    await page.close();
  }
});

for (const target of ["Add section", "section row", "module title"]) {
  test(`a blocked ${target} request cannot replay on Back and a fresh request works`, async () => {
    const sourceName = `Save source (${target})`;
    const destinationName = `Destination (${target})`;
    const a = await createModule(sourceName, ["Before"]);
    const b = await createModule(destinationName, ["Existing", "Next"]);
    let failing = false;
    const page = await openNote(b, { sections: true, invoke(command, args) {
      if (failing && command === "sync_cards" && args.moduleId === a) throw new Error("test card save failure");
      return call(command, args);
    } });
    const editor = page.locator(".tiptap[contenteditable=true]");
    const source = page.getByRole("link", { name: sourceName, exact: true });
    const destination = page.getByRole("link", { name: destinationName, exact: true });
    const row = name => page.getByRole("list", { name: `Sections of ${destinationName}` })
      .getByRole("button", { name, exact: true });
    const request = async () => {
      if (target === "section row") return row("2 Next").click();
      if (target === "module title") return destination.click();
      await destination.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Add section", exact: true }).click();
    };
    try {
      if (target === "module title") {
        await row("1 Existing").click();
        await editor.locator(":scope > h1.section-focus-start").waitFor();
      }
      await source.click();
      await editor.getByText("Notes for Before.", { exact: true }).waitFor();
      failing = true;
      await editor.locator(":scope > p").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Prompt :: answer");
      const blocked = page.waitForEvent("dialog");
      const attempted = request();
      const dialog = await blocked;
      assert.match(dialog.message(), /Could not save flashcards/);
      await dialog.accept();
      await attempted;
      assert.equal(new URL(page.url()).pathname, `/${a}`);

      failing = false;
      await page.evaluate(() => history.back());
      await editor.getByText("Notes for Existing.", { exact: true }).waitFor();
      const visible = () => editor.locator(":scope > h1").filter({ visible: true }).allTextContents();
      assert.deepEqual(await visible(), target === "module title" ? ["1\u00a0Existing"] : ["1\u00a0Existing", "2\u00a0Next"]);

      await source.click();
      await page.waitForURL(`**/${a}`);
      await editor.locator(":scope > p").filter({ hasText: "Prompt" }).waitFor();
      await request();
      await page.waitForURL(`**/${b}`);
      if (target === "Add section") {
        await editor.locator(":scope > h1").nth(2).waitFor();
        await page.keyboard.type("Added");
        assert.deepEqual(await visible(), ["3\u00a0Added"]);
      } else {
        await editor.getByText("Notes for Next.", { exact: true }).waitFor();
        assert.deepEqual(await visible(), target === "section row" ? ["2\u00a0Next"] : ["1\u00a0Existing", "2\u00a0Next"]);
      }
    } finally {
      await page.close();
    }
  });
}

test("only the latest sidebar section click commits while a card save is pending", async () => {
  const source = await createModule("Pending card save", ["Source"]);
  const { promise: saving, resolve: started } = Promise.withResolvers();
  const { promise: held, resolve: release } = Promise.withResolvers();
  const page = await openNote(source, { sections: true, async invoke(command, args) {
    if (command === "sync_cards" && args.moduleId === source && args.cards.length > 0) {
      started();
      await held;
    }
    return call(command, args);
  } });
  try {
    for (const name of ["Computing", "Archive"]) {
      await page.getByRole("button", { name: `Expand sections of ${name}` }).click();
    }
    const editor = page.locator(".tiptap[contenteditable=true]");
    await editor.locator(":scope > p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Prompt :: answer");
    await saving;

    const historyLength = await page.evaluate(() => history.length);
    await page.getByRole("list", { name: "Sections of Computing" })
      .getByRole("button", { name: "3 Algorithms", exact: true }).click();
    await page.getByRole("list", { name: "Sections of Archive" })
      .getByRole("button", { name: "2 Appendix", exact: true }).click();
    assert.equal(new URL(page.url()).pathname, `/${source}`);
    release();

    await page.waitForURL(`**/${archive}`);
    await editor.getByText("Notes for Appendix.", { exact: true }).waitFor();
    assert.deepEqual(await editor.locator(":scope > h1").filter({ visible: true }).allTextContents(), ["2\u00a0Appendix"]);
    assert.equal(await page.evaluate(() => history.length), historyLength + 1);
    await page.evaluate(() => history.back());
    await page.waitForURL(`**/${source}`);
  } finally {
    release();
    await page.close();
  }
});

test("card ID conflict repair indexes a hidden card without leaving section focus", async () => {
  const cardId = crypto.randomUUID();
  const initialize = fragment => {
    const paragraph = fragment.get(1);
    paragraph.setAttribute("cardId", cardId);
    const text = paragraph.get(0);
    text.delete(0, text.length);
    text.insert(0, "Question :: answer");
  };
  const owner = await createModule("Original card", ["Before"], initialize);
  await call("sync_cards", { moduleId: owner, cards: [{ id: cardId, kind: "basic", front: "Question", back: "answer" }] });
  const moduleId = await createModule("Copied card", ["Before", "Middle", "After"], initialize);

  const { promise: focused, resolve: release } = Promise.withResolvers();
  const page = await openNote(moduleId, { async invoke(command, args) {
    if (command === "sync_cards" && args.moduleId === moduleId) await focused;
    return call(command, args);
  } });
  try {
    await focusMiddleSection(page);
    release();
    await page.evaluate(moduleId => {
      const check = async () => {
        window.hiddenCardIndexed = (await window.coreCall("card_schedules", { moduleId })).length === 1;
        if (!window.hiddenCardIndexed) setTimeout(check, 50);
      };
      void check();
    }, moduleId);
    await page.waitForFunction(() => window.hiddenCardIndexed, null, { timeout: 4000 });
    const [copied] = await call("card_schedules", { moduleId });
    const [existing] = await call("card_schedules", { moduleId: owner });
    assert.notEqual(copied.id, existing.id);
    assert.deepEqual(await page.locator(".tiptap > h1").filter({ visible: true }).allTextContents(), ["2\u00a0Middle"]);
  } finally {
    release();
    await page.close();
  }
});

test("Insert heading above adopts the hidden next chapter with sidebar sections off", async () => {
  const moduleId = await createModule("Insert parent", ["Before", "Middle", "After"]);
  const page = await openNote(moduleId);
  try {
    await focusMiddleSection(page);
    await page.locator(".tiptap > p").filter({ hasText: "Notes for Middle." }).evaluate((node) => {
      const { editor } = node.parentElement;
      editor.commands.setTextSelection(editor.view.posAtDOM(node, node.childNodes.length));
      editor.view.focus();
    });
    await page.keyboard.press("Enter");
    await page.keyboard.type("/insert title");
    await page.getByRole("option", { name: /Insert heading above/ }).click();
    await page.keyboard.type("Parent");
    const editor = page.locator(".tiptap");
    await editor.locator(":scope > h2").filter({ hasText: "After" }).waitFor();
    assert.deepEqual(await editor.locator(":scope > h1").filter({ visible: true }).allTextContents(),
      ["1\u00a0Before", "2\u00a0Middle", "3\u00a0Parent"]);
  } finally {
    await page.close();
  }
});

function createImageSection(name) {
  return createModule(name, ["Before", "Middle", "After"], fragment => {
    fragment.insert(4, [new Y.XmlElement("image")]);
  });
}

test("focused Select All highlights only its section before and after a peer edit", async () => {
  const moduleId = await createImageSection("Image selection");
  const page = await openNote(moduleId);
  try {
    await focusMiddleSection(page);
    await page.keyboard.press("Meta+a");
    const editor = page.locator(".tiptap");
    const highlights = () => editor.locator(".text-range-selected").allTextContents();
    assert.deepEqual(await highlights(), ["Middle", "Notes for Middle."]);
    await syncPeerEdit(page, moduleId, fragment => fragment.get(3).get(0).insert(0, "Peer edit. "));
    await editor.getByText("Peer edit. Notes for Middle.", { exact: true }).waitFor();
    await page.keyboard.press("Meta+a");
    assert.deepEqual(await highlights(), ["Middle", "Peer edit. Notes for Middle."]);
  } finally {
    await page.close();
  }
});

async function dispatchReplacement(block, { start, end, data, applyDefault = false, cancelable = true }) {
  return block.evaluate((element, { start, end, data, applyDefault, cancelable }) => {
    const text = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    const range = new StaticRange({ startContainer: text, startOffset: start, endContainer: text, endOffset: end });
    const event = new InputEvent("beforeinput", { bubbles: true, cancelable, inputType: "insertReplacementText", data });
    // InputEventInit cannot supply target ranges. Emulate the browser's text
    // mutation over the explicit target range when beforeinput is allowed.
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    if (element.closest(".tiptap").dispatchEvent(event) && applyDefault) {
      text.replaceData(start, end - start, data);
    }
    return event.defaultPrevented;
  }, { start, end, data, applyDefault, cancelable });
}

const gifBytes = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

async function leaveAndReadSaved(page, moduleId) {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.locator(".tiptap").waitFor({ state: "detached" });
  return savedBlocks(moduleId);
}

async function pastePng(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  });
  await page.keyboard.press("ControlOrMeta+v");
}

for (const method of ["drop", "paste"]) {
  test(`Chromium: an image file ${method} stays after the focused heading in the saved note`, async () => {
    const moduleId = await createModule(`Image file ${method}`, ["Before", "Middle", "After"], fragment => {
      if (method === "paste") fragment.insert(4, [new Y.XmlElement("image")]);
    });
    const page = await openNote(moduleId);
    const directory = await mkdtemp(join(tmpdir(), "memnoter-input-"));
    try {
      await focusMiddleSection(page);
      await page.locator(".tiptap").evaluate((node, method) => {
        node.addEventListener(method, event => { node.dataset.trustedFileEvent = String(event.isTrusted); }, { capture: true, once: true });
      }, method);
      if (method === "drop") {
        const path = join(directory, "new.gif");
        await writeFile(path, Buffer.from(gifBytes, "base64"));
        const { x, y } = await page.locator(".section-focus-start").boundingBox();
        const session = await page.context().newCDPSession(page);
        for (const type of ["dragEnter", "dragOver", "drop"]) {
          await session.send("Input.dispatchDragEvent", {
            type, x: x + 1, y: y + 1, data: { items: [], files: [path], dragOperationsMask: 1 },
          });
        }
        await session.detach();
      } else {
        await page.keyboard.press("Meta+a");
        await pastePng(page);
      }
      const editor = page.locator(".tiptap");
      assert.equal(await editor.getAttribute("data-trusted-file-event"), "true");
      await page.waitForFunction(() => document.querySelector(".tiptap").editor.getJSON().content
        .some(node => node.type === "image" && node.attrs.fileId));
      const saved = await leaveAndReadSaved(page, moduleId);
      const middle = saved.findIndex(block => block.endsWith(">Middle</heading>"));
      const after = saved.findIndex(block => block.endsWith(">After</heading>"));
      const uploaded = saved.findIndex(block => block.startsWith("<image ") && block.includes("fileId="));
      assert.ok(uploaded > middle && uploaded < after, JSON.stringify(saved));
    } finally {
      await page.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const moveFocus of [false, true]) {
  test(moveFocus
    ? "Chromium: a pending image upload cannot insert after section focus moves"
    : "Chromium: a pending image upload stays in its section after a peer edits the preceding section", async () => {
    const moduleId = await createModule("Delayed image", ["Before", "Middle", "After"]);
    const uploading = Promise.withResolvers();
    const release = Promise.withResolvers();
    const page = await openNote(moduleId, {
      invoke: async (command, args) => {
        if (command === "save_file") {
          uploading.resolve();
          await release.promise;
        }
        return call(command, args);
      },
    });
    try {
      await focusMiddleSection(page);
      const before = await savedBlocks(moduleId);
      if (!moveFocus) await page.keyboard.press("Meta+a");
      await pastePng(page);
      await uploading.promise;
      if (moveFocus) {
        const toc = page.getByRole("navigation", { name: "Table of contents" });
        await toc.getByRole("button", { name: "2 Middle", exact: true }).hover();
        await toc.getByRole("button", { name: "Unfocus 2 Middle", exact: true }).press("Enter");
        await toc.getByRole("button", { name: "1 Before", exact: true }).hover();
        await toc.getByRole("button", { name: "Focus on 1 Before", exact: true }).press("Enter");
        await page.locator(".section-focus-start").filter({ hasText: "Before" }).waitFor();
      } else {
        await syncPeerEdit(page, moduleId, fragment => fragment.get(1).get(0).insert(0, "Peer edit. "), { persist: true });
        await page.locator(".tiptap > p").filter({ hasText: /^Peer edit\. Notes for Before\.$/ }).waitFor({ state: "attached" });
      }
      release.resolve();
      const discard = page.getByRole("button", { name: "Discard failed image operations" });
      const inserted = page.locator(".tiptap .note-image-host");
      await discard.or(inserted).first().waitFor({ state: "attached" });
      assert.equal(await discard.isVisible(), moveFocus);
      if (moveFocus) await discard.click();
      else await page.locator(".section-focus-start").filter({ hasText: "Middle" }).waitFor();

      const saved = await leaveAndReadSaved(page, moduleId);
      if (moveFocus) {
        assert.deepEqual(saved, before);
      } else {
        assert.match(saved[3], /^<image .*fileId=/);
        assert.deepEqual(saved.filter((_, i) => i !== 3), [
          before[0], "<paragraph>Peer edit. Notes for Before.</paragraph>", ...before.slice(2),
        ]);
      }
    } finally {
      release.resolve();
      await page.close();
    }
  });
}

for (const sections of [true, false]) {
  test(`Chromium: a pending image pasted at a focused title stays before a peer's new chapter (${sections ? "sidebar" : "Contents"})`, async () => {
    const name = "Chapter boundary image";
    const moduleId = await createModule(name, ["Before", "Middle", "After"], fragment => fragment.delete(3, 1));
    const uploading = Promise.withResolvers();
    const release = Promise.withResolvers();
    const page = await openNote(moduleId, {
      sections,
      invoke: async (command, args) => {
        if (command === "save_file") {
          uploading.resolve();
          await release.promise;
        }
        return call(command, args);
      },
    });
    try {
      if (sections) {
        await page.getByRole("list", { name: `Sections of ${name}` })
          .getByRole("button", { name: "2 Middle", exact: true }).click();
      } else {
        const contents = page.getByRole("navigation", { name: "Table of contents" });
        await contents.getByRole("button", { name: "2 Middle", exact: true }).hover();
        await contents.getByRole("button", { name: "Focus on 2 Middle", exact: true }).press("Enter");
      }
      const focused = page.locator(".tiptap > h1.section-focus-start").filter({ hasText: "Middle" });
      await focused.click();
      // The paste needs the first position in the heading, independent
      // of line wrapping and the platform's Home shortcut.
      await focused.evaluate(node => {
        const editor = node.parentElement.editor;
        editor.commands.setTextSelection(editor.view.posAtDOM(node, 0));
      });
      await waitForEditorSelection(page);
      assert.equal(await focused.evaluate(node => {
        const { selection } = node.parentElement.editor.state;
        return selection.empty && selection.$from.parentOffset === 0;
      }), true, "caret at the start of the focused title");
      await pastePng(page);
      await uploading.promise;
      await syncPeerEdit(page, moduleId, fragment => {
        const heading = new Y.XmlElement("heading");
        heading.setAttribute("level", 1);
        heading.setAttribute("data-toc-id", "peer-chapter");
        heading.setAttribute("id", "peer-chapter");
        const title = new Y.XmlText();
        title.insert(0, "Peer chapter");
        heading.insert(0, [title]);
        fragment.insert(3, [heading]);
      }, { persist: true });
      await page.locator(".tiptap > h1").filter({ hasText: "Peer chapter" }).waitFor({ state: "attached" });
      await focused.waitFor();
      const beforeImage = await savedBlocks(moduleId);
      release.resolve();
      const discard = page.getByRole("button", { name: "Discard failed image operations" });
      const image = page.locator(".tiptap .note-image-host");
      await discard.or(image).first().waitFor();
      assert.equal(await discard.isVisible(), false, "image upload reported a failed operation");
      await focused.waitFor();
      const saved = await leaveAndReadSaved(page, moduleId);
      assert.match(saved[3], /^<image .*fileId=/);
      // Nothing follows the image inside the focused chapter, so the paste adds
      // an empty line after it (PRI-381).
      assert.equal(saved[4], "<paragraph></paragraph>");
      assert.deepEqual(saved.filter((_, i) => i !== 3 && i !== 4), beforeImage);
    } finally {
      release.resolve();
      await page.close();
    }
  });
}

for (const schedule of ["microtask", "timer"]) {
  test(`Chromium: a programmatic edit queued as a ${schedule} from trusted input reveals its hidden heading`, async () => {
    const moduleId = await createModule("Queued programmatic edit", ["Before", "Middle", "After"]);
    const page = await openNote(moduleId);
    try {
      await focusMiddleSection(page);
      const editor = page.locator(".tiptap");
      await editor.evaluate((node, schedule) => {
        node.addEventListener("input", event => {
          if (!event.isTrusted) return;
          const { editor } = node;
          const edit = () => editor.view.dispatch(editor.state.tr.insertText("Updated ", 1));
          if (schedule === "microtask") queueMicrotask(edit);
          else setTimeout(edit, 0);
        }, { once: true });
      }, schedule);
      await page.keyboard.type("x");
      await editor.locator(":scope > h1").filter({ hasText: "Updated Before" }).waitFor({ timeout: 3000 });
      assert.equal(await editor.locator(".section-focus-start").count(), 0);
      const saved = await leaveAndReadSaved(page, moduleId);
      assert.match(saved[0], />Updated Before<\/heading>$/);
    } finally {
      await page.close();
    }
  });
}

test("the input backstop keeps hidden edits from DOM events and observers out of the saved note", async () => {
  const moduleId = await createModule("Raw input boundary", ["Before", "Middle", "After"]);
  const page = await openNote(moduleId);
  try {
    const before = await savedBlocks(moduleId);
    const editor = page.locator(".tiptap");
    const escaped = [];
    await focusMiddleSection(page);
    for (const input of ["keydown", "insertText", "insertReplacementText", "deleteContentBackward", "deleteContentForward",
      "compositionstart", "compositionupdate", "compositionend", "paste", "drop", "cut", "mutation"]) {
      await editor.evaluate((node, input) => {
        const { editor } = node;
        const hidden = node.querySelector("p").firstChild;
        if (input === "mutation") {
          hidden.appendData(" escaped");
          return;
        }
        const init = { bubbles: true, cancelable: true };
        const event = input === "keydown" ? new KeyboardEvent(input, { ...init, key: "F8" })
          : input.startsWith("composition") ? new CompositionEvent(input, init)
          : input === "paste" || input === "cut" ? new ClipboardEvent(input, init)
          : input === "drop" ? new DragEvent(input, init)
          : new InputEvent("beforeinput", { ...init, inputType: input, data: "escaped" });
        // Stand in for an editor handler that computed a bad destination despite
        // the valid visible caret. No input metadata is attached to its edit.
        const { view } = editor;
        const { handleDOMEvents } = view.props;
        view.setProps({ handleDOMEvents: {
          ...handleDOMEvents,
          [event.type]: () => {
            const pos = view.posAtDOM(hidden, 0);
            view.dispatch(editor.state.tr.insertText("escaped ", pos));
            return true;
          },
        } });
        try { node.dispatchEvent(event); }
        finally { view.setProps({ handleDOMEvents }); }
      }, input);
      // Let the observer reconcile an actual DOM mutation before reading the editor.
      await page.evaluate(() => new Promise(requestAnimationFrame));
      if (await editor.locator(":scope > p").first().textContent() !== "Notes for Before.") escaped.push(input);
      if (escaped.length) break;
    }
    const saved = await leaveAndReadSaved(page, moduleId);
    assert.deepEqual({ escaped, saved }, { escaped: [], saved: before });
  } finally {
    await page.close();
  }
});

for (const engine of ["Chromium", "WebKit"]) {
  test(`${engine}: an image drop before the focused heading neither previews nor moves the image`, async () => {
    const moduleId = await createModule("Image drop boundary", ["Before", "Middle", "After"], fragment => {
      const image = new Y.XmlElement("image");
      image.setAttribute("src", "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7");
      image.setAttribute("width", 100);
      image.setAttribute("height", 100);
      fragment.insert(4, [image]);
    });
    const page = await openNote(moduleId, { engine });
    try {
      await focusMiddleSection(page);
      const before = await savedBlocks(moduleId);
      const image = page.locator(".tiptap .note-image-host img");
      await image.waitFor();
      const box = await image.boundingBox();
      const heading = await page.locator(".section-focus-start").boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(heading.x + 1, heading.y + 1, { steps: 10 });
      await page.locator("[data-moving]").waitFor();
      const markerVisible = await page.locator(".note-image-drop-indicator").isVisible();
      await page.mouse.up();
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await page.locator(".tiptap").waitFor({ state: "detached" });
      const saved = await savedBlocks(moduleId);
      assert.deepEqual({ markerVisible, saved }, { markerVisible: false, saved: before });
    } finally {
      await page.close();
    }
  });

  test(`${engine}: replacement text cannot write to a hidden code target from a visible caret`, async () => {
    const moduleId = await createModule("Hidden code target", ["Before", "Middle", "After"], fragment => {
      const code = new Y.XmlElement("codeBlock");
      const text = new Y.XmlText();
      text.insert(0, "value ");
      code.insert(0, [text]);
      fragment.insert(2, [code]);
    });
    const page = await openNote(moduleId, { engine });
    try {
      await focusMiddleSection(page);
      const prevented = await dispatchReplacement(page.locator(".tiptap pre code"), { start: 5, end: 6, data: ". " });
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await page.locator(".tiptap").waitFor({ state: "detached" });
      const code = (await savedBlocks(moduleId)).find(block => block.startsWith("<codeblock"));
      assert.equal(prevented, true);
      assert.match(code, />value <\/codeblock>$/);
    } finally {
      await page.close();
    }
  });

  test(`${engine}: noncancelable replacement restores hidden DOM and leaves saved Yjs unchanged`, async () => {
    const moduleId = await createModule("Native hidden mutation", ["Before", "Middle", "After"]);
    const page = await openNote(moduleId, { engine });
    try {
      await focusMiddleSection(page);
      const before = await savedBlocks(moduleId);
      const hidden = page.locator(".tiptap > p").first();
      await dispatchReplacement(hidden, { start: 0, end: 5, data: "Hidden edit", applyDefault: true, cancelable: false });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const rendered = await hidden.textContent();
      const saved = await leaveAndReadSaved(page, moduleId);
      assert.deepEqual({ rendered, saved }, { rendered: "Notes for Before.", saved: before });
    } finally {
      await page.close();
    }
  });

  test(`${engine}: replacement text after focused Select All edits only its explicit word target`, async () => {
    const moduleId = await createImageSection("Replace image selection");
    const page = await openNote(moduleId, { engine });
    try {
      await focusMiddleSection(page);
      const before = await savedBlocks(moduleId);
      await page.keyboard.press("Meta+a");
      const block = page.locator(".tiptap > p").filter({ hasText: "Notes for Middle." });
      const prevented = await dispatchReplacement(block, { start: 0, end: "Notes".length, data: "Details", applyDefault: true });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const saved = await leaveAndReadSaved(page, moduleId);
      assert.deepEqual({ prevented, saved }, {
        prevented: false,
        saved: [...before.slice(0, 3), "<paragraph>Details for Middle.</paragraph>", ...before.slice(4)],
      });
    } finally {
      await page.close();
    }
  });
}

test("Chromium: input-only insertText after focused Select All keeps hidden sections unchanged", async () => {
  const moduleId = await createImageSection("Input-only image selection");
  const page = await openNote(moduleId);
  try {
    await focusMiddleSection(page);
    const before = await savedBlocks(moduleId);
    await page.keyboard.press("Meta+a");
    const inputEvents = await page.locator(".tiptap").evaluate(node => {
      const events = [];
      const record = event => events.push([event.type, event.inputType]);
      node.addEventListener("beforeinput", record);
      node.addEventListener("input", record);
      try {
        document.execCommand("insertText", false, "Revised section");
        return events;
      } finally {
        node.removeEventListener("beforeinput", record);
        node.removeEventListener("input", record);
      }
    });
    assert.deepEqual(inputEvents, [["input", "insertText"]]);
    await page.locator(".tiptap > h1.section-focus-start").filter({ hasText: "Revised section" }).waitFor();
    const saved = await leaveAndReadSaved(page, moduleId);
    assert.deepEqual(saved.slice(0, 2), before.slice(0, 2));
    assert.deepEqual(saved.slice(-2), before.slice(-2));
    assert.equal(saved.slice(2, -2).filter(block => block.includes(">Revised section<")).length, 1);
  } finally {
    await page.close();
  }
});

test("WebKit: Enter confirms a focused Select All composition without adding a paragraph", async () => {
  const moduleId = await createImageSection("IME confirmation");
  const page = await openNote(moduleId, { engine: "WebKit" });
  try {
    await focusMiddleSection(page);
    const before = await savedBlocks(moduleId);
    await page.keyboard.press("Meta+a");
    const editor = page.locator(".tiptap");
    await editor.dispatchEvent("compositionstart", { bubbles: true, cancelable: true });
    await editor.dispatchEvent("compositionupdate", { bubbles: true, cancelable: true, data: "に" });
    await page.keyboard.insertText("日本");
    await editor.evaluate(node => {
      node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
      // The IME consumes the browser's default Enter action on confirmation.
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
    });
    await page.locator(".tiptap > h1.section-focus-start").filter({ hasText: "日本" }).waitFor();
    const saved = await leaveAndReadSaved(page, moduleId);
    assert.deepEqual(saved.slice(0, 2), before.slice(0, 2));
    assert.deepEqual(saved.slice(-2), before.slice(-2));
    const edited = saved.slice(2, -2).filter(block => !block.startsWith("<image"));
    assert.deepEqual(edited.map(block => block.replace(/^<[^>]+>/, "").replace(/<\/[^>]+>$/, "")), ["日本"]);
  } finally {
    await page.close();
  }
});

test("a narrow note keeps the header actions and both Find rows on screen", async () => {
  const page = await openNote(course);
  try {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.keyboard.press("Meta+Alt+f");
    const find = page.getByRole("textbox", { name: "Find", exact: true });
    await find.fill("Notes");
    await page.getByRole("textbox", { name: "Replace with" }).waitFor();
    await page.waitForFunction(() => {
      const controls = document.querySelectorAll(".app-header button, .app-header a, .floating-surface:has(input[aria-label=Find]) :is(button,input)");
      return Array.from(controls).every(control => {
        const rect = control.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth;
      });
    });
    await page.getByRole("button", { name: "Toggle replace" }).click();
    await page.getByRole("textbox", { name: "Replace with" }).waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
});

for (const all of [false, true]) {
  test(all ? "Replace All reveals the whole note before editing hidden matches" : "Replace reveals a hidden current match before changing it", async () => {
    const name = all ? "Replace all sections" : "Replace in sections";
    const moduleId = await createModule(name, ["Before", "Middle", "After"]);
    const page = await openNote(moduleId, { sections: true });
    try {
      await page.keyboard.press("Meta+Alt+f");
      await page.getByRole("textbox", { name: "Find", exact: true }).fill("Notes for");
      await page.getByRole("textbox", { name: "Replace with" }).fill("Summary of");
      await page.getByText("Match 1 of 3", { exact: true }).waitFor();
      const input = page.getByRole("textbox", { name: "Replace with" });
      for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
        const accepted = await input.evaluate((node, ime) => node.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...ime }),
        ), ime);
        assert.ok(accepted, "confirming an IME candidate leaves Enter to the browser");
        assert.ok(!(await page.locator(".tiptap").textContent()).includes("Summary of"));
      }
      await page.getByRole("list", { name: `Sections of ${name}` })
        .getByRole("button", { name: "2 Middle", exact: true }).click();
      const editor = page.locator(".tiptap");
      await editor.locator(".section-focus-start").waitFor();
      const replace = page.getByRole("button", { name: all ? "Replace all" : "Replace", exact: true });
      // Observe what is visible at the first write, before any follow-up reveal.
      await editor.evaluate(element => {
        element.editor.on("beforeTransaction", ({ transaction }) => {
          if (transaction.docChanged && !("focusedAtReplace" in element.dataset)) {
            element.dataset.focusedAtReplace = String(element.classList.contains("section-focused"));
          }
        });
      });
      await replace.click();
      if (!all) {
        await editor.locator(":scope > h1").first().waitFor();
        assert.equal(await editor.locator(":scope > p").first().textContent(), "Notes for Before.");
        await replace.click();
      }
      assert.equal(await editor.getAttribute("data-focused-at-replace"), "false");
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await editor.waitFor({ state: "detached" });
      assert.deepEqual((await savedBlocks(moduleId)).filter(block => block.startsWith("<paragraph")).map(block => block.replace(/<[^>]+>/g, "")),
        ["Summary of Before.", all ? "Summary of Middle." : "Notes for Middle.", all ? "Summary of After." : "Notes for After."]);
    } finally {
      await page.close();
    }
  });
}

test("a closed untitled section click follows its heading when a peer inserts an earlier chapter", async () => {
  const name = "Untitled during sync";
  const moduleId = await createModule(name, ["First", "", "Last"]);
  const { promise: readStarted, resolve: startRead } = Promise.withResolvers();
  const { promise: releaseRead, resolve: finishRead } = Promise.withResolvers();
  let loading = false;
  const page = await openNote(course, { sections: true, async invoke(command, args) {
    if (command === "get_content" && args.moduleId === moduleId && loading) {
      startRead();
      await releaseRead;
    }
    return call(command, args);
  } });
  try {
    await page.getByRole("button", { name: `Expand sections of ${name}` }).click();
    const row = page.getByRole("list", { name: `Sections of ${name}` })
      .getByRole("button", { name: "2 Untitled section", exact: true });
    await row.waitFor();
    loading = true;
    await row.click();
    const editor = page.locator(".tiptap");
    await readStarted;
    await syncPeerEdit(page, moduleId, fragment => {
      const heading = new Y.XmlElement("heading");
      heading.setAttribute("level", 1);
      const text = new Y.XmlText();
      text.insert(0, "Peer chapter");
      heading.insert(0, [text]);
      fragment.insert(0, [heading]);
    }, { persist: true });
    finishRead();
    await editor.locator(".section-focus-start").waitFor();
    assert.deepEqual(await editor.locator(":scope > h1:visible").allTextContents(), ["3\u00a0"]);
    assert.equal(await editor.getByText("An unfinished chapter.", { exact: true }).isVisible(), true);
  } finally {
    finishRead();
    await page.close();
  }
});
