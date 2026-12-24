// The side panel: the note or another file beside a full-page file, and its tabs.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { chromium, webkit } from "playwright";
import { browserHarness, installTestBridge } from "./support/browser.mjs";

function noteState() {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, "Symmetric matrices.");
  paragraph.insert(0, [text]);
  doc.getXmlFragment("default").insert(0, [paragraph]);
  const state = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return state;
}

function samplePdf() {
  const stream = "BT /F1 18 Tf 20 180 Td (Example equation) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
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

// The mocked database keeps what was saved across a reload.
const setup = ({ state, agent }) => {
  Object.defineProperty(navigator, "platform", { value: "Linux x86_64" });
  localStorage.setItem("agent-settings", JSON.stringify({ enabled: agent, agent: "claude", approval: "delete" }));
  const saved = key => JSON.parse(sessionStorage.getItem(key) ?? "[]");
  const save = (key, value) => sessionStorage.setItem(key, JSON.stringify([...saved(key), value]));
  window.saved = saved;
  const file = (id, name) => ({ kind: "pdf", contentId: `${id}-content`, id, moduleId: "algebra", moduleName: "Algebra", name, size: 600, pageCount: 1, createdAt: 0, available: true });
  window.installTestBridge({ tauri: { invoke: async (command, args) => {
    if (command === "plugin:window|is_fullscreen") return false;
    if (command.startsWith("plugin:")) return 1;
    if (command === "modules") return [{ id: "algebra", name: "Algebra" }, { id: "cells", name: "Cells" }];
    if (command === "list_documents") return [file("main", "Main.pdf"), file("other", "Other.pdf")].filter(doc => doc.id !== sessionStorage.getItem("deleted")).filter(doc => !args?.moduleId || doc.moduleId === args.moduleId);
    if (command === "document_path") return `/${args.documentId ?? "example"}.pdf`;
    if (command === "get_content") return args.moduleId === "algebra"
      ? { state, updates: saved("notes").map((bytes, index) => ({ id: index + 1, bytes })), files: [] }
      : { state: [], updates: [], files: [] };
    if (command === "add_update") {
      if (args.moduleId !== "algebra") throw new Error("Wrong note persisted");
      save("notes", args.bytes);
      return { id: saved("notes").length, bytes: args.bytes };
    }
    if (command === "load_annotations") return { state: null, revision: 0, generation: "g" };
    if (command === "save_annotation_update") {
      save("annotated", args.documentId);
      return { state: args.bytes, revision: saved("annotated").length, generation: "g" };
    }
    if (command === "agent_probe") return { state: "cli-missing" };
    if (command === "agent_chat_list") return saved("chats").map(chat => chat.meta);
    if (command === "agent_chat_read") return saved("chats").find(chat => chat.id === args.id)?.body ?? null;
    if (command === "agent_chat_write") {
      sessionStorage.setItem("chats", JSON.stringify([...saved("chats").filter(chat => chat.id !== args.id), args]));
      return null;
    }
    if (command === "sync_status") return { enabled: false, account: null };
    return [];
  } } });
};

async function reader(agent, run) {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(10000);
    const errors = [], requests = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => requests.push(request.url()));
    await page.route("**/repos/princhman/memnoter/releases/latest", route => route.fulfill({ status: 404, json: {} }));
    await page.route("**/*.pdf", route => route.fulfill({ contentType: "application/pdf", body: samplePdf() }));
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${setup.toString()})(${JSON.stringify({ state: noteState(), agent })});`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/main`);
    await page.locator(".textLayer").getByText("Example equation").waitFor();
    await run(page, requests);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
}

const panelOf = page => page.getByRole("complementary", { name: "Beside the file" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
// The main viewer's tools are in the header; a side viewer keeps its own.
const tab = (page, name) => panelOf(page).getByRole("tab", { name });
const zoom = scope => scope.getByLabel("Zoom level").innerText();

// Draws in the middle of what a viewer shows.
async function draw(page, tool, viewport) {
  await tool.click();
  const box = await viewport.boundingBox();
  const x = box.x + box.width / 2 - 40, y = box.y + 150;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 30, { steps: 8 });
  await page.mouse.up();
  await tool.click();
}

test("the note beside a file saves, undoes only itself and comes back after a reload", async () => {
  await reader(false, async (page, requests) => {
    await button(page, "Show side panel").click();
    assert.deepEqual(await page.getByRole("tab").allInnerTexts(), ["Note", "Files"]);
    const note = panelOf(page).locator(".tiptap[contenteditable=true]");
    await note.getByText("Symmetric matrices.").waitFor();
    await draw(page, page.locator("#pdf-toolbar").getByRole("button", { name: "Draw on PDF" }), page.locator(".pdf-viewport").first());
    await page.waitForFunction(() => window.saved("annotated").length === 1);

    await note.getByText("Symmetric matrices.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" They diagonalise.");
    await page.waitForFunction(() => window.saved("notes").length > 0);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector('[aria-label="Beside the file"] .tiptap').textContent === "Symmetric matrices.");
    assert.deepEqual(await page.evaluate(() => window.saved("annotated")), ["main"]);
    await page.keyboard.press("Control+Shift+z");
    await note.getByText("They diagonalise.").waitFor();
    const count = await page.evaluate(() => window.saved("notes").length);
    await page.waitForFunction(count => window.saved("notes").length >= count, count);
    await page.waitForTimeout(600);

    await page.reload();
    await panelOf(page).getByText("Symmetric matrices. They diagonalise.").waitFor();
    await button(page, "Hide side panel").click();
    await panelOf(page).waitFor({ state: "detached" });
    assert.equal(requests.some(url => /components\/agent\/(panel|host|conversation|composer)|lib\/agent\/(chat|session|mcp|tools)/.test(url)), false, "no agent code with the feature off");
  });
});

test("a second file keeps its own zoom and annotations", async () => {
  await reader(false, async page => {
    await button(page, "Show side panel").click();
    await tab(page, "Files").click();
    const panel = panelOf(page);
    await panel.getByText("Other", { exact: true }).waitFor();
    assert.equal(await panel.getByText("Main", { exact: true }).count(), 0);
    // The tab already says Files, and its actions share the tabs' row.
    assert.equal(await panel.getByRole("link", { name: "Files", exact: true }).count(), 0);
    const row = await panel.getByRole("tab", { name: "Files" }).boundingBox();
    const add = await panel.getByRole("button", { name: "New folder" }).boundingBox();
    assert.ok(Math.abs(add.y + add.height / 2 - row.y - row.height / 2) < 4);
    await panel.getByText("Other", { exact: true }).click();
    await panel.locator(".textLayer").getByText("Example equation").waitFor();
    await panel.getByRole("button", { name: "Open full screen" }).waitFor();
    const main = page.locator("#pdf-toolbar");
    const before = await zoom(main), beside = await zoom(panel);
    await panel.getByRole("button", { name: "Zoom in" }).click();
    assert.notEqual(await zoom(panel), beside);
    assert.equal(await zoom(main), before);

    // The zoom shortcut goes to whichever viewer has focus.
    const zoomed = await zoom(panel);
    await page.locator(".pdf-viewport").first().click({ position: { x: 200, y: 300 } });
    await page.keyboard.press("Control+Alt+ArrowDown");
    await page.waitForFunction(before => document.querySelector('#pdf-toolbar [aria-label="Zoom level"]').textContent !== before, before);
    assert.equal(await zoom(panel), zoomed);

    await draw(page, panel.getByRole("button", { name: "Draw on PDF" }), panel.locator(".pdf-viewport"));
    await page.waitForFunction(() => window.saved("annotated").length === 1);
    await draw(page, main.getByRole("button", { name: "Draw on PDF" }), page.locator(".pdf-viewport").first());
    await page.waitForFunction(() => window.saved("annotated").length === 2);
    assert.deepEqual(await page.evaluate(() => window.saved("annotated")), ["other", "main"]);

    await tab(page, "Note").click();
    await panel.locator(".tiptap").waitFor();
    await tab(page, "Files").click();
    assert.equal(await zoom(panel), zoomed);
  });
});

test("one button, with tabs that keep the draft, the note and the last choice", async () => {
  await reader(true, async page => {
    await button(page, "Show side panel").click();
    await panelOf(page).locator(".tiptap[contenteditable=true]").getByText("Symmetric matrices.").waitFor();
    const at = await tab(page, "Chat").boundingBox();
    await tab(page, "Chat").click();
    const chat = page.getByRole("complementary", { name: "Agent chat" });
    const message = chat.getByRole("textbox", { name: "Message" });
    await message.fill("Half a question");
    assert.deepEqual(await chat.getByRole("tab", { name: "Chat" }).boundingBox(), at, "tabs stay put");

    // The chat's name sits where the note's does; past chats have their own button.
    const title = chat.getByRole("heading", { name: "New chat" });
    const line = await title.boundingBox();
    const past = chat.getByRole("button", { name: "Past chats" });
    await past.focus();
    await page.keyboard.press("Enter");
    await chat.getByText("No past chats yet.").waitFor();
    await chat.getByRole("heading", { name: "Past chats" }).waitFor();
    assert.equal(await past.getAttribute("aria-pressed"), "true");
    await past.click();
    await message.waitFor();
    await chat.getByRole("tab", { name: "Note" }).click();
    const note = await panelOf(page).getByRole("button", { name: /^Note: Algebra/ }).boundingBox();
    assert.equal(note.y + note.height / 2, line.y + line.height / 2);
    assert.equal(note.x, line.x);
    await tab(page, "Chat").click();

    // Arrow keys move along the tabs, and focus follows into the other box.
    await chat.getByRole("tab", { name: "Note" }).click();
    await message.waitFor({ state: "hidden" });
    await tab(page, "Note").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.activeElement?.textContent === "Chat" && document.activeElement.closest('[aria-label="Agent chat"]'));
    assert.equal(await message.innerText(), "Half a question");

    // Closed from Chat, it reopens on Chat.
    await button(page, "Hide side panel").click();
    await panelOf(page).waitFor({ state: "detached" });
    await message.waitFor({ state: "hidden" });
    await button(page, "Show side panel").click();
    await message.waitFor();

    // Each shortcut shows its tab, and closes the panel when it already shows.
    await page.keyboard.press("Control+Shift+d");
    await message.waitFor({ state: "hidden" });
    assert.equal(await tab(page, "Files").getAttribute("aria-selected"), "true");
    await page.keyboard.press("Control+j");
    await message.waitFor();
    await page.keyboard.press("Control+j");
    await message.waitFor({ state: "hidden" });
    await button(page, "Show side panel").waitFor();

    // Three tabs and the controls fit the narrowest panel, without shifting.
    await button(page, "Show side panel").click();
    const divider = page.locator("[role=separator]:visible");
    for (let step = 0; step < 8; step++) { await divider.focus(); await page.keyboard.press("ArrowRight"); }
    const places = [];
    for (const name of ["Note", "Files", "Chat"]) {
      const row = page.locator("[data-side-tabs]:visible");
      await row.getByRole("tab", { name }).click();
      assert.equal((await row.boundingBox()).width, 320);
      assert.ok(await row.evaluate(row => row.scrollWidth <= row.clientWidth), `${name} fits`);
      places.push(await row.getByRole("tab", { name: "Chat" }).boundingBox());
    }
    assert.deepEqual(places[1], places[0]);
    assert.deepEqual(places[2], places[0]);
    await button(page, "Hide side panel").click();

    await page.setViewportSize({ width: 900, height: 700 });
    await button(page, "Show side panel").click();
    await page.getByRole("button", { name: "Close side panel" }).click();
    await button(page, "Show side panel").waitFor();
  });
});

test("a zoom chosen for a wider pane fits a narrower one and stays saved", async () => {
  await reader(false, async page => {
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("pdf-view:other")));
    const fits = () => panelOf(page).locator(".pdf-viewport").evaluate(element => element.querySelector(".pdf-page").getBoundingClientRect().width <= element.clientWidth + 1);
    await page.evaluate(() => localStorage.setItem("pdf-view:other", JSON.stringify({ page: 1, zoom: 2.5, width: 1200 })));
    await button(page, "Show side panel").click();
    await tab(page, "Files").click();
    await panelOf(page).getByText("Other", { exact: true }).click();
    await panelOf(page).locator(".pdf-page canvas").first().waitFor();
    await page.waitForTimeout(300);
    assert.ok(await fits(), "the page fits the pane");
    assert.deepEqual([(await stored()).zoom, (await stored()).width], [2.5, 1200]);

    // A zoom picked here is this pane's own.
    await panelOf(page).getByRole("button", { name: "Zoom in" }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("pdf-view:other")).width < 1200);
    assert.ok((await stored()).zoom < 2.5);
  });
});

test("a view saved in a wider pane opens with the page inside a narrower one", async () => {
  await reader(false, async page => {
    const viewer = page.locator(".pdf-viewport").first();
    const offset = () => viewer.evaluate(element => {
      const sheet = element.querySelector(".pdf-page").getBoundingClientRect(), box = element.getBoundingClientRect();
      return [Math.round(sheet.left - box.left), Math.round(box.left + element.clientWidth - sheet.right)];
    });
    const open = async () => { await page.reload(); await viewer.locator("canvas").first().waitFor(); await page.waitForTimeout(500); };
    // A zoom the page fits at in both panes, as the full width saves it.
    await page.evaluate(() => localStorage.setItem("pdf-view:main", JSON.stringify({ page: 1, zoom: 1 })));
    await open();
    const wide = await page.evaluate(() => localStorage.getItem("pdf-view:main"));
    await button(page, "Show side panel").click();
    await page.evaluate(view => localStorage.setItem("pdf-view:main", view), wide);
    await open();
    const [left, right] = await offset();
    assert.ok(left >= 0 && Math.abs(left - right) <= 2, `the page is centred: ${left}, ${right}`);
  });
});

test("Ctrl+J leaves the chat alone in the Word and slides editors and in a dialog", async () => {
  await reader(true, async page => {
    await button(page, "Show side panel").click();
    await tab(page, "Chat").click();
    // By label, since an open dialog hides the rest of the page from roles.
    const message = page.locator("[aria-label=Message]");
    await message.waitFor();
    // Stand-ins for the editors, which keep these keys for justifying text.
    for (const editor of ["word-editor", "presentation-editor"]) {
      await page.evaluate(name => {
        const box = document.body.appendChild(document.createElement("div"));
        box.className = name;
        box.appendChild(document.createElement("textarea")).focus();
      }, editor);
      await page.keyboard.press("Control+j");
      await page.waitForTimeout(150);
      assert.ok(await message.isVisible(), editor);
      await page.evaluate(name => document.querySelector(`.${name}`).remove(), editor);
    }
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Control+j");
    await page.waitForTimeout(150);
    assert.ok(await message.isVisible(), "a dialog is open");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    // Elsewhere the same keys do hide it.
    await page.keyboard.press("Control+j");
    await message.waitFor({ state: "hidden" });
  });
});

test("@ in the message box works as in a note and stays readable", async () => {
  await reader(true, async page => {
    await button(page, "Show side panel").click();
    await tab(page, "Chat").click();
    const chat = page.getByRole("complementary", { name: "Agent chat" });
    const message = chat.getByRole("textbox", { name: "Message" });
    // The box is an editor, but not laid out like a note.
    assert.equal((await message.boundingBox()).height, 56);
    await message.pressSequentially("Compare @Other");
    const list = page.getByRole("option", { name: /^Other/ }).first();
    await list.waitFor();

    // Escape closes the list and nothing else.
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "detached" });
    await message.waitFor();
    for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
    await message.pressSequentially("@Other");
    await list.waitFor();
    await page.keyboard.press("Enter");
    const chip = message.getByRole("button", { name: "@Other" });
    await chip.waitFor();
    // Inline text, not a block of its own, so a long name wraps with the words around it.
    assert.equal(await chip.evaluate(element => getComputedStyle(element).display), "inline");
    assert.equal((await page.evaluate(() => window.saved("chats"))).length, 0, "choosing does not send");

    // Undo takes the mention back, as in a note.
    await page.keyboard.press("Control+z");
    await chip.waitFor({ state: "detached" });
    await page.keyboard.press("Control+Shift+z");
    await chip.waitFor();

    // Enter on the mention follows it, and leaves the message unsent.
    await chip.focus();
    await page.keyboard.press("Enter");
    assert.equal((await page.evaluate(() => window.saved("chats"))).length, 0);
    assert.equal(await chip.count(), 1);
    await message.focus();

    await page.keyboard.press("Enter");
    const sent = chat.locator("[data-slot=bubble-content]");
    await sent.getByRole("button", { name: "@Other" }).waitFor();
    assert.equal(await message.getByRole("button").count(), 0);
    await page.waitForFunction(() => window.saved("chats")[0]?.body.includes('"kind":"file"'));

    await page.evaluate(() => sessionStorage.setItem("deleted", "other"));
    await page.reload();
    await sent.getByText("@Other").waitFor();
    assert.equal(await sent.getByRole("button").count(), 0, "a deleted file is plain text");
  });
});

test("a removed chip stays removed until its file is opened again", async () => {
  await reader(true, async page => {
    await button(page, "Show side panel").click();
    await tab(page, "Files").click();
    await panelOf(page).getByText("Other", { exact: true }).click();
    await tab(page, "Chat").click();
    const chat = page.getByRole("complementary", { name: "Agent chat" });
    const chip = chat.getByRole("button", { name: "Leave out Other" });
    await chip.click();
    await chat.getByRole("tab", { name: "Files" }).click();
    await tab(page, "Chat").click();
    await chat.getByRole("button", { name: "Leave out Main" }).waitFor();
    assert.equal(await chip.count(), 0);

    await chat.getByRole("tab", { name: "Files" }).click();
    await panelOf(page).getByRole("button", { name: "All files" }).click();
    await panelOf(page).getByText("Other", { exact: true }).click();
    await tab(page, "Chat").click();
    await chip.waitFor();
  });
});

test("Linux gets the PDF destination menu", async () => {
  await reader(false, async page => {
    await page.getByRole("button", { name: "Choose PDF destination" }).click();
    const items = page.getByRole("menuitemradio");
    await items.first().waitFor();
    assert.deepEqual(await items.allTextContents(), ["Open beside noteCtrl+Alt+O", "Open in FilesCtrl+Alt+Shift+O"]);
    await page.getByRole("menuitemradio", { name: /Open in Files/ }).click();
    await page.waitForURL(/\/files\?/);
  });
});
