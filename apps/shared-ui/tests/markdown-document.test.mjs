import assert from "node:assert/strict";
import { test } from "node:test";
import { browserHarness, waitForEditorSelection } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);

test("edits an unassigned Markdown file through Files and saves its UTF-8 bytes", async () => {
  const server = await createServer({ logLevel: "error" });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1040, height: 660 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let record = {
      id: "reading", name: "Reading.markdown", moduleId: "", moduleName: "", size: 30,
      pageCount: null, available: true, kind: "markdown", contentId: "original", createdAt: 0,
    };
    const original = "---\r\ntag: draft\r\n---\r\n\r\n# Reading\r\nA :: B {{plain}}\r\n \t\r\n\r\n- [ ] Read it\r\n\r\n<div>Keep this HTML</div>\r\n\r\n```js title=\"A\"\r\nsame\r\n```\r\n\r\n```js title=\"B\"\r\nsame\r\n```\r\n";
    let saved = original;
    const writes = [];
    const reveals = [];
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";
    await page.route("**/copied.png", route => route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") }));
    await page.route("**/markdown-test-core", async route => {
      const { command, args } = route.request().postDataJSON();
      let result = null;
      if (command === "list_documents") result = [record];
      if (command === "read_document_content") result = { contentId: record.contentId, base64: Buffer.from(saved).toString("base64") };
      if (command === "document_path") result = "/documents/reading.markdown";
      if (command.startsWith("plugin:opener|reveal")) reveals.push(saved);
      if (command === "save_document_content") {
        writes.push(args);
        saved = Buffer.from(args.bytesBase64, "base64").toString("utf8");
        record = { ...record, contentId: `saved-${writes.length}` };
        result = record;
      }
      if (command === "publish_document") result = record;
      if (command === "rename_document") record = { ...record, name: args.name };
      if (["modules", "sidebar_items", "file_folder_items", "due_counts", "unindexed_card_modules", "unindexed_modules"].includes(command)) result = [];
      if (command.startsWith("plugin:")) result = 0;
      await route.fulfill({ json: result });
    });
    await page.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        const response = await fetch("/markdown-test-core", { method: "POST", body: JSON.stringify({ command, args }) });
        return response.json();
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await page.getByRole("button", { name: /^Reading.*Markdown/ }).click();
    const editor = page.locator('[data-markdown-document] .tiptap[contenteditable=true]');
    const paragraph = editor.getByText("A :: B {{plain}}", { exact: true });
    await paragraph.waitFor();
    // Contents appear on open, before any edit publishes a new outline.
    await page.getByRole("navigation", { name: "Table of contents" }).locator(".toc-dash").first().waitFor();
    const reveal = page.getByRole("button", { name: /^Show in / });
    const revealed = () => page.waitForResponse(response => response.url().endsWith("/markdown-test-core") && response.request().postDataJSON()?.command?.startsWith("plugin:opener|reveal"));
    const revealing = revealed();
    await reveal.click();
    await revealing;
    assert.deepEqual(reveals, [original]);
    assert.equal(writes.length, 0);

    await paragraph.evaluate(element => {
      const editor = element.closest(".tiptap").editor;
      let end;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.textContent.startsWith("A :: B")) end = pos + node.nodeSize - 1;
      });
      editor.commands.focus(end);
    });
    await waitForEditorSelection(page);
    await page.keyboard.type(" edited");
    await editor.getByText("A :: B {{plain}} edited", { exact: true }).waitFor();
    const saving = page.waitForResponse(response => response.url().endsWith("/markdown-test-core") && response.request().postDataJSON()?.command === "save_document_content");
    await reveal.click();
    await saving;
    assert.equal(writes[0].expectedContentId, "original");
    assert.equal(saved, original.replace("{{plain}}", "{{plain}} edited"));

    await editor.getByRole("checkbox", { name: "Task complete" }).check();
    await editor.evaluate((element, png) => {
      const { editor } = element;
      editor.commands.focus("end");
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(png), char => char.charCodeAt(0))], "pasted.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, png);
    await editor.getByRole("img", { name: "pasted.png" }).waitFor();
    await editor.evaluate(element => {
      element.editor.commands.focus("end");
      const data = new DataTransfer();
      data.setData("text/html", `<img src="${location.origin}/copied.png" alt="Copied">`);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await editor.getByRole("img", { name: "Copied" }).waitFor();
    // A note's audio clip is stored as an image. It can't be embedded, so keep its name.
    await editor.evaluate(element => {
      element.editor.commands.focus("end");
      const data = new DataTransfer();
      data.setData("text/html", '<img data-file-id="00000000-0000-4000-8000-000000000001" alt="memnoter-audio:mpeg:Vowels.mp3">');
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await editor.getByText("Vowels.mp3").waitFor();
    const afterPaste = revealed();
    await reveal.click();
    await afterPaste;
    assert.ok(saved.includes("- [x] Read it"));
    assert.ok(saved.includes(`![pasted.png](data:image/png;base64,${png})`));
    assert.ok(saved.includes(`![Copied](data:image/png;base64,${png})`));
    assert.ok(saved.includes("Vowels.mp3") && !saved.includes("memnoter-audio"));
    assert.equal(reveals[reveals.length - 1], saved);

    // Equal-looking blocks keep their own source when the first is deleted.
    await editor.evaluate(({ editor }) => {
      let found;
      editor.state.doc.descendants((node, pos) => { if (!found && node.type.name === "codeBlock") found = { from: pos, to: pos + node.nodeSize }; });
      editor.commands.deleteRange(found);
    });
    const afterDelete = revealed();
    await reveal.click();
    await afterDelete;
    assert.ok(saved.includes('<div>Keep this HTML</div>\r\n\r\n```js title="B"') && !saved.includes('title="A"'), saved);

    // Cutting and pasting a whole block keeps its source too.
    await editor.evaluate(element => {
      const { editor } = element;
      let pos;
      editor.state.doc.forEach((node, offset) => { if (node.type.name === "codeBlock") pos = offset; });
      editor.commands.setNodeSelection(pos);
      const data = new DataTransfer();
      element.dispatchEvent(new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }));
      editor.commands.focus("end");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const afterMove = revealed();
    await reveal.click();
    await afterMove;
    assert.equal(saved.split('```js title="B"').length, 2, saved);

    await page.getByRole("button", { name: "Rename file" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Updated.markdown");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByRole("button", { name: /^Updated.*Markdown/ }).waitFor();
    assert.equal(record.name, "Updated.md");
    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    await server.close();
  }
});
