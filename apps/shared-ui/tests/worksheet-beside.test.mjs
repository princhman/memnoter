import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import * as Y from "yjs";
import { chromium, webkit } from "playwright";
import { browserHarness, installTestBridge } from "./support/browser.mjs";

function noteState() {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, "The same operation on both sides preserves an equation.");
  paragraph.insert(0, [text]);
  doc.getXmlFragment("default").insert(0, [paragraph]);
  const state = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return state;
}

function algebraBank() {
  return {
    questions: { q: { title: "Solve 2x + 3 = 11", order: 0, revisionId: "r" } },
    revisions: { r: { questionId: "q", rootPartId: "p", parts: { p: { label: "", cropIds: [] } } } },
    attempts: { a: { title: "Algebra practice", questions: [{ questionId: "q", revisionId: "r" }] } },
    answers: {}, crops: {},
  };
}

function samplePdf() {
  const stream = "BT /F1 18 Tf 20 180 Td (Example equation) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 240] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return `${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

test("opening, resizing and hiding worksheet Files preserves edits to the worksheet and its module note", async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    const engine = process.env.BROWSER === "webkit" ? webkit : chromium;
    browser = await engine.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/repos/princhman/memnoter/releases/latest", route => route.fulfill({ status: 404, json: {} }));
    const setup = ({ state, bank }) => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      localStorage.setItem("app-state", JSON.stringify({ modulePageByModule: { algebra: "questions" } }));
      window.noteUpdates = [];
      window.answerUpdates = [];
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === "plugin:window|is_fullscreen") return false;
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "algebra", name: "Algebra" }, { id: "equations", name: "Equation rules" }];
        if (command === "question_bank_enabled") return true;
        if (command === "question_bank_get") return bank;
        if (command === "worksheet_answer_documents_load") return args.leafPartIds.map(() => ({ document: window.answerUpdates.at(-1) ?? [0, 0], expected: "base", plainText: null }));
        if (command === "worksheet_answer_document_load") return { document: window.answerUpdates.at(-1) ?? [0, 0], expected: "base", plainText: null };
        if (command === "worksheet_answer_document_save") {
          window.answerUpdates.push(args.document);
          const key = JSON.stringify([args.attemptId, args.revisionId, args.leafPartId]);
          bank.answers[key] = { text: "Subtract 3, then divide by 2. x = 4." };
          return { bank, expected: "base" };
        }
        if (command === "get_content") return args.moduleId === "algebra" ? {
          state, updates: window.noteUpdates, files: [],
        } : { state: [], updates: [], files: [] };
        if (command === "list_documents") return [
          { kind: "pdf", id: "proof-pdf", moduleId: "algebra", moduleName: "Algebra", name: "Example.pdf", size: 600, pageCount: 1, createdAt: 0, available: true },
          { kind: "pdf", id: "other-pdf", moduleId: "equations", moduleName: "Equation rules", name: "Other.pdf", size: 600, pageCount: 1, createdAt: 0, available: true },
        ].filter(doc => !args?.moduleId || doc.moduleId === args.moduleId);
        if (command === "document_path") return "/example.pdf";
        if (command === "add_update") {
          assertNoteModule(args.moduleId);
          const update = { id: window.noteUpdates.length + 1, bytes: args.bytes };
          window.noteUpdates.push(update);
          return update;
        }
        if (command === "sync_status") return { enabled: false, account: null };
        return [];
      } } });
      function assertNoteModule(moduleId) {
        if (moduleId !== "algebra") throw new Error("Wrong note persisted");
      }
    };
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${setup.toString()})(${JSON.stringify({ state: noteState(), bank: algebraBank() })});`);
    await page.route("**/example.pdf", route => route.fulfill({ contentType: "application/pdf", body: samplePdf() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/algebra`);
    await page.getByRole("button", { name: /^Resume Algebra practice/ }).click();
    const answer = page.locator(".worksheet-answer-input[contenteditable=true]");
    await answer.waitFor();
    // The side pane button sits to the right of Finish in the header.
    const finishBox = await page.getByRole("button", { name: "Finish", exact: true }).boundingBox();
    const showFiles = page.getByRole("button", { name: "Show files", exact: true });
    const hideFiles = page.getByRole("button", { name: "Hide files", exact: true });
    const aside = page.getByRole("complementary", { name: "Files", exact: true });
    const besideBox = await showFiles.boundingBox();
    assert.ok(besideBox.x > finishBox.x + finishBox.width, "Show files follows Finish");
    const proof = process.env.PROOF_DIR;
    const pause = () => proof ? page.waitForTimeout(900) : Promise.resolve();
    await pause();
    await page.keyboard.press("Meta+k");
    await page.getByRole("combobox").fill("Show or hide files");
    await page.getByRole("option", { name: /Show or hide files/ }).click();
    const example = aside.getByRole("button").filter({ has: page.getByText("Example", { exact: true }) });
    await example.waitFor();
    assert.equal(await aside.getByText("Other", { exact: true }).count(), 0);
    assert.equal(await aside.getByRole("button", { name: "Add PDF", exact: true }).count(), 0);
    await aside.getByRole("button", { name: "Notes", exact: true }).click();
    const note = aside.locator(".tiptap[contenteditable=true]");
    await note.waitFor();
    await pause();
    await answer.click();
    await page.keyboard.type("Subtract 3, then divide by 2. x = 4.", { delay: proof ? 50 : 0 });
    await pause();
    await page.waitForFunction(() => window.answerUpdates.length &&
      !Object.keys(localStorage).some(key => key.startsWith("worksheet-drafts:")));
    // Click below the note's only paragraph, in the editor's trailing padding.
    await note.click();
    const waitForNoteCaret = selectPosition => page.waitForFunction(selectPosition => {
      const element = document.querySelector('aside[aria-label="Files"] .tiptap');
      const { state, view } = element.editor;
      const position = selectPosition === "end" ? state.doc.content.size - 1 : selectPosition;
      const selection = window.getSelection();
      return view.hasFocus() && state.selection.empty && state.selection.head === position &&
        selection?.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode) &&
        view.posAtDOM(selection.anchorNode, selection.anchorOffset) === position;
    }, selectPosition);
    await waitForNoteCaret("end");
    await page.keyboard.press("End");
    await waitForNoteCaret("end");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Check by substituting x back in.", { delay: proof ? 50 : 0 });
    assert.equal(await note.innerHTML(),
      "<p>The same operation on both sides preserves an equation.</p><p>Check by substituting x back in.</p>");
    await pause();
    await page.waitForFunction(() => window.answerUpdates.length && window.noteUpdates.length &&
      !Object.keys(localStorage).some(key => key.startsWith("worksheet-drafts:")));
    assert.equal(await answer.innerText(), "Subtract 3, then divide by 2. x = 4.");
    const lastParagraph = note.locator("p").last();
    const lastLine = await lastParagraph.boundingBox();
    await page.mouse.click(lastLine.x + 2, lastLine.y + lastLine.height / 2);
    await waitForNoteCaret("The same operation on both sides preserves an equation.".length + 3);
    assert.equal(await page.getByRole("alert").filter({ hasText: /acknowledge|Couldn't save/ }).count(), 0);
    const separator = page.getByRole("separator", { name: "Resize files panel" });
    const before = await aside.boundingBox();
    const handle = await separator.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 65, handle.y + handle.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.ok((await aside.boundingBox()).width > before.width + 40);
    await pause();
    if (proof) {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: join(proof, "desktop-light.png") });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor({ state: "attached" });
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(proof, "desktop-dark.png") });
    }
    await hideFiles.click();
    await aside.waitFor({ state: "hidden" });
    assert.match(await answer.innerText(), /x = 4/);
    await pause();
    await showFiles.click();
    await note.waitFor();
    assert.match(await note.innerText(), /Check by substituting/);
    await aside.getByRole("button", { name: "All files", exact: true }).click();
    await example.click();
    await aside.locator(".textLayer").getByText("Example equation").waitFor();
    await hideFiles.click();
    assert.match(await answer.innerText(), /x = 4/);
    await page.close();
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});

async function openNativeBank(page, server, bank) {
  const pdf = Buffer.from(samplePdf());
  await page.addInitScript(({ bank, data, total }) => {
    const documents = [{ kind: "pdf", contentId: "pdf-content", id: "algebra-pdf", moduleId: "algebra", moduleName: "Algebra",
      name: "Example.pdf", size: total, pageCount: 1, createdAt: 0, available: true }];
    window.installTestBridge({ native(message) {
      if (message.kind !== "call") return;
      const { id, command, args } = message;
      let value = null;
      if (command === "modules") value = [{ id: "algebra", name: "Algebra" }];
      if (command === "get_content") value = { state: [], updates: [], files: [] };
      if (command === "question_bank_enabled") value = true;
      if (command === "question_bank_get") value = bank;
      // Keep the reserved crop geometry in place while the image is in flight.
      if (command === "resolve_card_image" && args.fileId === "crop-a2") return;
      if (command === "worksheet_answer_document_load") value = { document: [0, 0], expected: "base", plainText: null };
      if (command === "list_documents") value = documents.filter(doc => !args?.moduleId || doc.moduleId === args.moduleId);
      if (command === "read_pdf_chunk" && args.documentId === "algebra-pdf") value = { total, offset: 0, data };
      if (["unindexed_modules", "unindexed_card_modules", "card_schedules", "sync_cards"].includes(command)) value = [];
      queueMicrotask(() => window.__memnoterBridge.resolve(id, value));
    } });
  }, { bank, data: pdf.toString("base64"), total: pdf.length });
  await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
  await page.waitForFunction(() => window.memnoterEditor);
}

test("phone worksheets keep the whole page width and the answered part label visible after rotation", async () => {
  const { createServer, webkit } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 414, height: 896 }, hasTouch: true, colorScheme: "dark" });
    page.setDefaultTimeout(10000);
    const bank = algebraBank();
    bank.questions.q.title = "A2";
    bank.revisions.r.parts.p.cropIds = ["first"];
    bank.revisions.r.crops = { first: { assetId: "crop-a2", partId: "p", pixelSize: [1200, 780],
      sourcePdfFileId: "algebra-pdf", pageIndex: 0, rotation: 0, rect: [0, 0, 1, 0.65] } };
    bank.revisions.r.parts.child = { label: "a", parentId: "p", order: 0, cropIds: [] };
    bank.answers[JSON.stringify(["a", "r", "child"])] = { text: "Solved" };
    await openNativeBank(page, server, bank);
    await page.evaluate(() => document.documentElement.classList.add("native-phone"));
    await page.evaluate(async () => {
      await window.memnoterEditor.open("algebra");
      await window.memnoterEditor.openQuestions("algebra");
    });
    await page.getByRole("button", { name: "Resume Algebra practice" }).tap();
    const attempt = page.getByRole("region", { name: "Algebra practice" });
    const part = attempt.locator(".worksheet-question-label").last();
    await part.tap();
    await attempt.getByText("Answered").waitFor();
    for (const [width, height] of [[414, 896], [896, 414], [375, 667]]) {
      await page.setViewportSize({ width, height });
      const sheet = await attempt.locator(".question-sheet-body").first().boundingBox();
      const bounds = await attempt.boundingBox();
      assert.ok(Math.abs(sheet.width - bounds.width) < 1);
      const crop = await attempt.locator(".question-sheet-crop").boundingBox();
      assert.ok(crop.width >= bounds.width - 14);
      const label = await part.boundingBox();
      const status = await attempt.getByText("Answered").boundingBox();
      assert.ok(label.x + label.width <= status.x && Math.abs(label.y - status.y) < 1);
      assert.equal(await part.evaluate(el => getComputedStyle(el.parentElement, "::before").content), "none");
    }
    await part.tap();
    await attempt.locator(".worksheet-answer-input").waitFor();
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("native Files opens a same-module PDF while a worksheet is hidden in Questions", async () => {
  const { createServer, webkit } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true });
    page.setDefaultTimeout(10000);
    await openNativeBank(page, server, algebraBank());
    await page.evaluate(async () => {
      document.documentElement.classList.add("native-tablet", "native-worksheet-beside-toolbar");
      await window.memnoterEditor.open("algebra");
      await window.memnoterEditor.openQuestions("algebra");
    });
    await page.getByRole("button", { name: "Resume Algebra practice" }).click();
    const attempt = page.getByRole("region", { name: "Algebra practice" });
    await attempt.waitFor();

    await page.evaluate(() => window.memnoterEditor.open("algebra"));
    await attempt.waitFor({ state: "hidden" });
    // Mirror the native module-filtered Files picker's handoff to the web host.
    await page.evaluate(async () => {
      const api = window.memnoterEditor;
      await api.open("algebra");
      await api.refreshDocuments("algebra");
      api.pdfCommand("openFile", "algebra-pdf");
    });
    const files = page.getByRole("complementary", { name: "Files" });
    await files.locator(".textLayer").getByText("Example equation").waitFor();

    await page.evaluate(() => window.memnoterEditor.openQuestions("algebra"));
    await files.waitFor({ state: "hidden" });
    await attempt.waitFor();
  } finally {
    await server.close();
  }
});

test("an iPad worksheet's sidebar button shows and hides the module's Files pane", async () => {
  const { createServer, webkit } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true,
      userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15" });
    page.setDefaultTimeout(10000);
    await openNativeBank(page, server, algebraBank());
    await page.evaluate(async () => {
      document.documentElement.classList.add("native-tablet", "native-worksheet-beside-toolbar");
      await window.memnoterEditor.open("algebra");
      await window.memnoterEditor.openQuestions("algebra");
    });
    await page.getByRole("button", { name: "Resume Algebra practice" }).click();
    await page.getByRole("region", { name: "Algebra practice" }).waitFor();
    const toggle = () => page.evaluate(() => window.dispatchEvent(new Event("worksheet-open-beside")));

    await toggle();
    const pane = page.getByRole("complementary", { name: "Worksheet side pane" });
    await pane.getByRole("button", { name: "Notes" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await toggle();
    await pane.waitFor({ state: "hidden" });
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("phone LaTeX commands use the space above the keyboard and stay tappable in a worksheet", async () => {
  const { createServer, webkit } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 414, height: 896 }, hasTouch: true, colorScheme: "dark" });
    page.setDefaultTimeout(10000);
    await openNativeBank(page, server, algebraBank());
    await page.evaluate(async () => {
      document.documentElement.classList.add("native-phone");
      await window.memnoterEditor.open("algebra");
      await window.memnoterEditor.openQuestions("algebra");
    });
    await page.getByRole("button", { name: "Resume Algebra practice" }).tap();
    const answer = page.locator(".worksheet-answer-input");
    await answer.tap();
    await page.evaluate(() => {
      // WKWebView reports the keyboard twice: the visual viewport shrinks,
      // and the native overlap also includes the 76pt formatting bar.
      Object.defineProperty(visualViewport, "height", { value: 550, configurable: true });
      window.memnoterEditor.setTopInset(96);
      window.memnoterEditor.setBottomInset(422);
    });
    await page.keyboard.type("$\\t");
    const list = page.getByRole("listbox", { name: "LaTeX commands" });
    await list.waitFor();
    const option = list.getByRole("option").first();
    const command = await option.locator(".font-mono").innerText();
    const menu = page.locator(".note-latex-menu");
    const rect = await menu.boundingBox();
    assert.ok(rect.height >= 132, JSON.stringify(rect));
    assert.ok(rect.y >= 96 && rect.y + rect.height <= 474, JSON.stringify(rect));
    assert.ok((await option.boundingBox()).height >= 44);
    await option.tap();
    await menu.waitFor({ state: "hidden" });
    assert.ok((await answer.textContent()).includes(command));
  } finally {
    await browser?.close();
    await server.close();
  }
});
