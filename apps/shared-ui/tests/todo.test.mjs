// The Todo page and quick capture, in the real app on the real core.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import * as Y from "yjs";
import { browserHarness, installTestBridge } from "./support/browser.mjs";

const { createServer } = browserHarness(import.meta.url);
const workspace = fileURLToPath(new URL("../../..", import.meta.url));
let server, browser, core, moduleId, page;
const pending = [];

function call(command, args = {}) {
  return new Promise((resolve, reject) => {
    pending.push(({ value, error }) => error ? reject(new Error(error.message ?? error)) : resolve(value));
    core.stdin.write(JSON.stringify({ command, args }) + "\n");
  });
}

const saved = async title => (await call("todos")).find(todo => todo.title === title);
const row = title => page.locator(`[data-todo-row][aria-label="${title}"]`);
const composer = () => page.getByPlaceholder("Add a todo");
const rects = () => page.locator("[data-todo-row], [data-todo-composer], h2")
  .evaluateAll(elements => elements.map(element => { const box = element.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; }));

function dateKey(days = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-");
}

// Waits until the core holds what the page shows.
async function until(check) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < deadline, "the core never reached the expected state");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function open(path) {
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => console.error(error));
  await page.context().route("https://api.github.com/repos/princhman/memnoter/releases/latest",
    route => route.fulfill({ status: 404, json: {} }));
  await page.exposeFunction("coreCall", call);
  await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${() => {
    window.installTestBridge({ tauri: { invoke: (command, args) => {
      if (command === "plugin:app|version") return "0.0.0";
      if (command === "plugin:window|is_fullscreen") return false;
      if (command.startsWith("plugin:") || command === "set_editor_history") return null;
      return window.coreCall(command, args);
    } } });
  }})();`);
  await page.goto(`http://localhost:${server.httpServer.address().port}${path}`);
}

async function seed(...todos) {
  for (const [index, todo] of todos.entries()) {
    await call("save_todo", { todo: { id: todo.title, created_at: Date.now() + index, deleted: false, ...todo } });
  }
}

before(async () => {
  execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], {
    cwd: workspace, env: { ...process.env, CARGO_BUILD_JOBS: "4" }, stdio: "pipe",
  });
  core = spawn(`${workspace}/target/debug/examples/command-harness`, [], { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: core.stdout }).on("line", line => pending.shift()(JSON.parse(line)));
  moduleId = await call("create_module", { name: "Logic" });
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  for (const [key, value] of Object.entries({ level: 1, id: "proofs", "data-toc-id": "proofs" })) heading.setAttribute(key, value);
  heading.insert(0, [new Y.XmlText("Proofs")]);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("Assume the negation.")]);
  doc.getXmlFragment("default").insert(0, [heading, paragraph]);
  await call("save_compaction", { moduleId, newState: Array.from(Y.encodeStateAsUpdate(doc)), updateId: 0 });
  doc.destroy();
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  browser = await chromium.launch();
});

beforeEach(async () => {
  await page?.close();
  for (const todo of await call("todos")) await call("save_todo", { todo: { ...todo, deleted: true } });
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (core && core.exitCode === null) {
    const exited = once(core, "exit");
    core.stdin.end();
    await exited;
  }
});

test("a date typed at the end of a new todo becomes its due date", async () => {
  await open("/todo");
  await page.getByText("Nothing to do").waitFor();
  assert.equal(await composer().evaluate(input => input === document.activeElement), true);
  await composer().pressSequentially("Read chapter four");
  const before = await rects();
  await composer().pressSequentially(" tomorrow");
  await page.locator("[data-date-phrase]", { hasText: "tomorrow" }).waitFor();
  await page.locator('[data-todo-composer] button[aria-label^="Date:"]').waitFor();
  assert.deepEqual(await rects(), before);
  await composer().press("Enter");
  await row("Read chapter four").waitFor();
  assert.equal(await composer().inputValue(), "");
  assert.equal(await composer().evaluate(input => input === document.activeElement), true);
  const todo = await until(() => saved("Read chapter four"));
  assert.equal(todo.due_on, dateKey(1));
  await page.getByRole("heading", { name: "Upcoming" }).waitFor();
  assert.match(await row("Read chapter four").textContent(), /Tomorrow/);
});

test("the date and module controls wait for a todo, and nothing moves when they come", async () => {
  await seed({ title: "Existing" });
  await open("/todo");
  await row("Existing").waitFor();
  const controls = page.locator("[data-todo-controls]");
  const shown = visible => page.waitForFunction(visible => {
    const element = document.querySelector("[data-todo-controls]");
    return element.inert !== visible && getComputedStyle(element).opacity === (visible ? "1" : "0");
  }, visible);
  const boxes = async () => [await rects(), await composer().boundingBox()];
  await shown(false);
  const empty = await boxes();
  // Hidden controls are not on the way to the list.
  await composer().press("Tab");
  assert.equal(await controls.evaluate(element => element.contains(document.activeElement)), false);
  await composer().pressSequentially("Read the appendix");
  await shown(true);
  assert.deepEqual(await boxes(), empty);
  await composer().fill("");
  await shown(false);

  await composer().pressSequentially("Read the appendix");
  // Where each control ends must not change once it takes a value.
  const ends = async () => Promise.all([/^Module/, /^Date/].map(async name => {
    const box = await controls.getByRole("button", { name }).boundingBox();
    return box.x + box.width;
  }));
  const places = await ends();
  await controls.getByRole("button", { name: "Module", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Logic" }).click();
  await controls.getByRole("button", { name: "Date", exact: true }).click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await controls.getByRole("button", { name: "Module: Logic" }).waitFor();
  await controls.getByRole("button", { name: /^Date: / }).waitFor();
  assert.deepEqual(await ends(), places);
  assert.deepEqual(await rects(), empty[0]);
  await composer().press("Enter");
  await shown(false);
  const todo = await until(() => saved("Read the appendix"));
  assert.deepEqual([todo.module_id, todo.due_on], [moduleId, dateKey(1)]);
});

test("the end of a long new todo stays in view after a module is picked", async () => {
  await open("/todo");
  await page.getByText("Nothing to do").waitFor();
  await composer().pressSequentially("Prepare the seminar questions on compactness and connectedness ".repeat(3));
  await page.locator("[data-todo-controls]").getByRole("button", { name: "Module", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Logic" }).click();
  await page.waitForFunction(() => {
    const input = document.activeElement;
    return input?.getAttribute("aria-label") === "Add a todo" && input.scrollLeft > 0
      && input.scrollWidth - input.clientWidth - input.scrollLeft < 2;
  });
});

test("checked rows stay where they are, then settle together", async () => {
  await seed({ title: "Anchor" }, { title: "First" }, { title: "Second" }, { title: "Third" });
  await open("/todo");
  await row("First").waitFor();
  await page.evaluate(() => {
    window.__settled = [];
    window.__collapsed = [];
    document.addEventListener("transitionend", event => {
      if (event.propertyName !== "grid-template-rows" || !event.target.hasAttribute("data-leaving")) return;
      const row = event.target.querySelector("[data-todo-row]");
      if (row) window.__collapsed.push(row.dataset.todoRow);
    }, true);
    new MutationObserver(() => {
      const leaving = document.querySelectorAll("[data-leaving] [data-todo-row]").length;
      if (leaving) window.__settled.push(leaving);
    }).observe(document.querySelector("main"), { subtree: true, attributes: true, attributeFilter: ["data-leaving"] });
  });
  const before = await rects();
  for (const title of ["Third", "Second", "First"]) {
    await row(title).getByRole("checkbox").click();
    await row(title).getByRole("checkbox", { checked: true }).waitFor();
    assert.deepEqual(await rects(), before);
  }
  for (const title of ["Third", "Second", "First"]) await row(title).waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.__settled[0]), 3);
  assert.deepEqual((await page.evaluate(() => window.__collapsed)).sort(), ["First", "Second", "Third"]);
  assert.ok((await saved("Third")).completed_at);
  assert.ok((await saved("Second")).completed_at);
  await page.getByRole("button", { name: "Done" }).click();
  await row("Second").getByRole("checkbox", { checked: true }).waitFor();
});

test("a title is edited where it stands", async () => {
  await seed({ title: "Draft the proof" }, { title: "Keep me" });
  await open("/todo");
  const title = row("Draft the proof").locator("[data-todo-title]");
  await title.waitFor();
  const before = await rects();
  const text = await title.boundingBox();
  await title.click();
  const field = page.getByRole("textbox", { name: "Title" });
  await field.waitFor();
  assert.deepEqual(await rects(), before);
  assert.deepEqual(await field.evaluate(element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; }), text);

  await field.fill("Abandoned");
  await field.press("Escape");
  await field.waitFor({ state: "detached" });
  await row("Draft the proof").locator("[data-todo-title]").click();
  await field.fill("");
  await field.press("Enter");
  await row("Draft the proof").locator("[data-todo-title]").waitFor();

  await row("Draft the proof").press("Enter");
  await field.fill("Write the proof today");
  await field.press("Enter");
  await row("Write the proof").waitFor();
  assert.equal((await until(() => saved("Write the proof"))).due_on, dateKey());
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Write the proof");
});

test("a deleted todo collapses, hands on the keyboard and comes back with Undo", async () => {
  await seed({ title: "Older" }, { title: "Newer" });
  await open("/todo");
  await row("Newer").waitFor();
  await composer().press("ArrowDown");
  await page.keyboard.press("Delete");
  await row("Newer").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Older");
  await until(async () => (await saved("Newer"))?.deleted);
  await page.getByRole("button", { name: "Undo" }).click();
  await row("Newer").waitFor();
  await until(async () => (await saved("Newer"))?.deleted === false);
});

test("Back restores the bottom of a scrolled Todo list after opening a source", async () => {
  await seed(
    { title: "Linked todo", module_id: moduleId, created_at: 1,
      source: { type: "heading", module_id: moduleId, heading_id: "proofs", label: "Logic / Proofs" } },
    ...Array.from({ length: 35 }, (_, index) => ({ title: `Practice exercise ${index + 1}` })),
    { title: "Finished todo", completed_at: Date.now() },
  );
  await open("/todo");
  const scroller = page.locator("main.app-scroll-container");
  const done = page.getByRole("button", { name: "Done", exact: true });
  await done.click();
  await row("Finished todo").waitFor();
  await page.waitForFunction(() => !document.querySelector("[data-todo-row='Finished todo']")?.parentElement.parentElement.getAnimations().length);
  const source = row("Linked todo").getByRole("button", { name: "Logic / Proofs" });
  await source.waitFor();
  await page.mouse.move(700, 650);
  await page.mouse.wheel(0, 2000);
  await page.waitForFunction(() => {
    const list = document.querySelector("main.app-scroll-container");
    return list && list.scrollTop > 0 && Math.abs(list.scrollTop + list.clientHeight - list.scrollHeight) <= 1;
  });
  const before = await scroller.evaluate(list => list.scrollTop);
  await source.click();
  await page.waitForFunction(() => document.querySelector(".tiptap")?.editor.state.selection.$head.parent.textContent === "Proofs");
  await page.goBack();
  await source.waitFor();
  assert.equal(await done.getAttribute("aria-expanded"), "true");
  await page.waitForFunction(top => Math.abs(document.querySelector("main.app-scroll-container").scrollTop - top) <= 1, before);
});

test("quick capture from a note links the heading and gives the caret back", async () => {
  await open(`/${moduleId}`);
  const paragraph = page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." });
  await paragraph.click();
  await page.keyboard.press("End");
  await page.waitForFunction(() => {
    const { state, view } = document.querySelector(".tiptap").editor;
    return view.hasFocus() && state.selection.$from.parentOffset === "Assume the negation.".length;
  });
  await page.keyboard.press("Control+Shift+A");
  const input = page.getByRole("dialog").getByPlaceholder("Add a todo");
  await input.waitFor();
  await page.locator("[data-todo-place]", { hasText: "Logic / Proofs" }).waitFor();
  await input.pressSequentially("Check the base case");
  await input.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.classList.contains("ProseMirror"));
  await page.keyboard.type(" Then conclude.");
  await page.locator(".tiptap p", { hasText: "Assume the negation. Then conclude." }).waitFor();
  const todo = await until(() => saved("Check the base case"));
  assert.equal(todo.module_id, moduleId);
  assert.deepEqual([todo.source.type, todo.source.heading_id], ["heading", "proofs"]);
});

test("adding from the note's menus leaves nothing in the note", async () => {
  await open(`/${moduleId}`);
  const paragraph = page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." });
  const input = page.getByRole("dialog").getByPlaceholder("Add a todo");
  const note = () => page.evaluate(() => {
    const { state } = document.querySelector(".tiptap").editor;
    return { doc: state.doc.toJSON(), from: state.selection.from, to: state.selection.to };
  });
  const closed = async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  };
  await paragraph.click();
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  await page.evaluate(() => {
    const { editor } = document.querySelector(".tiptap");
    editor.commands.setTextSelection(editor.state.selection.$from.end());
  });
  await page.keyboard.press("Enter");

  const blank = await note();
  await page.keyboard.type("/remind");
  await page.getByRole("option", { name: /Add to Todo/ }).waitFor();
  await page.keyboard.press("Enter");
  await input.waitFor();
  await closed();
  assert.deepEqual(await note(), blank);

  await paragraph.click({ clickCount: 3 });
  await page.waitForFunction(() => !document.querySelector(".tiptap").editor.state.selection.empty);
  const selected = await note();
  await paragraph.click({ button: "right", position: { x: 20, y: 8 } });
  assert.equal(await page.getByRole("option", { name: /Todo/ }).count(), 1);
  await page.getByRole("option", { name: /Add to Todo/ }).click();
  await input.waitFor();
  assert.match(await input.inputValue(), /^Assume the negation\./);
  await closed();
  assert.deepEqual(await note(), selected);
});
