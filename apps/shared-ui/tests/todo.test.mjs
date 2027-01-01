// The Todo page and quick capture, in the real app on the real core.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { browserHarness, installTestBridge } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);
const workspace = fileURLToPath(new URL("../../..", import.meta.url));
let server, browser, core, moduleId, page;
// Makes the core refuse matching saves, as a full disk would.
let failingSave;
const pending = [];

function call(command, args = {}) {
  if (command === "save_todo" && args.patch && failingSave?.(args.patch.change)) return Promise.reject(new Error("disk write failed"));
  return new Promise((resolve, reject) => {
    pending.push(({ value, error }) => error ? reject(new Error(error.message ?? error)) : resolve(value));
    core.stdin.write(JSON.stringify({ command, args }) + "\n");
  });
}

const saved = async title => (await call("todos")).find(todo => todo.title === title);
const row = title => page.locator(`[data-todo-row][aria-label="${title}"]`);
const composer = () => page.getByRole("textbox", { name: "Add a todo" });
const rects = () => page.locator("[data-todo-row], [data-todo-composer], h2")
  .evaluateAll(elements => elements.map(element => { const box = element.getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; }));

function dateKey(days = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-");
}

// Replaces a title being renamed by keyboard. `fill` selects in the page alone,
// which an editor that has only just taken focus can put back before it types.
async function retype(field, text) {
  await field.press("Control+a");
  if (text) await field.pressSequentially(text);
  else await field.press("Backspace");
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

async function open(path, now) {
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(8000);
  if (now) await page.clock.setFixedTime(now);
  page.on("pageerror", error => console.error(error));
  await page.context().route("https://api.github.com/repos/princhman/memnoter/releases/latest",
    route => route.fulfill({ status: 404, json: {} }));
  await page.exposeFunction("coreCall", call);
  await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${() => {
    // The keyboard cases exercise a desktop with no native Edit menu.
    Object.defineProperty(navigator, "platform", { value: "Linux x86_64" });
    Object.defineProperty(navigator, "userAgent", { value: "Linux x86_64" });
    const callbacks = new Map();
    let callback = 0;
    window.installTestBridge({ tauri: { transformCallback: run => { callbacks.set(++callback, run); return callback; }, invoke: (command, args) => {
      if (command === "plugin:event|listen" && args.event === "desktop-todos-changed") window.todosChanged = () => callbacks.get(args.handler)({ event: args.event, id: 0 });
      if (command === "plugin:app|version") return "0.0.0";
      if (command === "plugin:window|is_fullscreen") return false;
      if (command.startsWith("plugin:") || command === "set_editor_history") return null;
      // A refusal that arrives before the page has drawn the change.
      if (command === "save_todo" && window.refuseSaves) return Promise.reject(new Error("disk full"));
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

// A change that arrives from another device or window.
async function elsewhere(id, patch) {
  const todo = (await call("todos")).find(todo => todo.id === id);
  await call("save_todo", { todo: { ...todo, ...patch } });
  await page.evaluate(() => window.todosChanged());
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
  browser = await webkit.launch();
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
  assert.equal(await composer().textContent(), "");
  assert.equal(await composer().evaluate(input => input === document.activeElement), true);
  const todo = await until(() => saved("Read chapter four"));
  assert.equal(todo.due_on, dateKey(1));
  await page.getByRole("heading", { name: "Upcoming" }).waitFor();
  assert.match(await row("Read chapter four").textContent(), /Tomorrow/);
  // With no app menu, as on Windows and Linux, the keys undo and redo.
  await row("Read chapter four").focus();
  await page.keyboard.press("Control+Z");
  await row("Read chapter four").waitFor({ state: "detached" });
  // The empty list hands the keyboard to the composer, where the keys edit text.
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Control+Shift+Z");
  await row("Read chapter four").waitFor();
});

test("the date and module controls wait for a todo, and nothing moves when they come", async () => {
  await seed({ title: "Existing" });
  // The controls hold room for any date this year. On New Year's Eve, tomorrow's
  // label gains a year and outgrows it. This one has among the longest labels.
  await open("/todo", new Date(2026, 8, 29, 12));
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
  // WebKit hands focus back a moment after the menu closes; a date menu opened
  // before then would lose it and close again.
  const pickModule = async () => {
    await controls.getByRole("button", { name: "Module", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Logic" }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Add a todo");
  };
  await pickModule();
  await controls.getByRole("button", { name: "Date", exact: true }).click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await controls.getByRole("button", { name: "Module: Logic" }).waitFor();
  await controls.getByRole("button", { name: /^Date: / }).waitFor();
  assert.deepEqual(await ends(), places);
  assert.deepEqual(await rects(), empty[0]);
  await composer().press("Enter");
  await shown(false);
  const todo = await until(() => saved("Read the appendix"));
  assert.deepEqual([todo.module_id, todo.due_on], [moduleId, "2026-09-30"]);

  // Clearing the text drops what was picked for it.
  await composer().pressSequentially("Skim today");
  await pickModule();
  await controls.getByRole("button", { name: /^Date: / }).click();
  await page.getByRole("button", { name: "No date" }).click();
  // Emptying the field needs it focused, and the picker is still handing that back.
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Add a todo");
  await retype(composer(), "");
  await shown(false);
  await composer().pressSequentially("Skim today");
  await controls.getByRole("button", { name: "Module", exact: true }).waitFor();
  await controls.getByRole("button", { name: /^Date: / }).waitFor();
});

test("a dead key or an input method's Enter keeps the draft in the composer", async () => {
  await open("/todo");
  await page.getByText("Nothing to do").waitFor();
  await composer().pressSequentially("Half a thought");
  await composer().dispatchEvent("keydown", { key: "Dead", code: "KeyN", altKey: true });
  await composer().dispatchEvent("keydown", { key: "Enter", keyCode: 229 });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  assert.equal(new URL(page.url()).pathname, "/todo");
  assert.equal(await composer().textContent(), "Half a thought");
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

test("@ mentions a section in a new todo, which links to it and survives a rename", async () => {
  await open("/todo");
  await page.getByText("Nothing to do").waitFor();
  await composer().pressSequentially("Revise @Proo");
  await page.getByRole("option", { name: /Proofs/ }).waitFor();
  // Enter picks from the menu; it does not add the todo.
  await composer().press("Enter");
  await composer().locator(".mention-chip", { hasText: "Logic › Proofs" }).waitFor();
  await composer().pressSequentially("tomorrow");
  await composer().press("Enter");
  const title = "Revise @Logic › Proofs";
  await row(title).waitFor();
  const todo = await until(() => saved(title));
  const mention = { label: "Logic › Proofs", target: { kind: "heading", id: moduleId, nodeId: "proofs", locator: null } };
  assert.deepEqual([todo.mentions, todo.due_on], [[mention], dateKey(1)]);

  // Renaming around the mention keeps it, and dropping it forgets the link.
  await row(title).press("Enter");
  const field = page.getByRole("textbox", { name: "Title" });
  await field.locator(".mention-chip").waitFor();
  await field.press("End");
  await field.pressSequentially(" again");
  await field.press("Enter");
  assert.deepEqual((await until(() => saved(`${title} again`))).mentions, [mention]);
  await row(`${title} again`).locator(".mention-chip [role=button]").click();
  await page.waitForURL(`**/${moduleId}`);

  await page.goBack();
  await row(`${title} again`).press("Enter");
  await retype(field, "Revise");
  await field.press("Enter");
  assert.equal((await until(() => saved("Revise"))).mentions ?? null, null);
});

test("quick capture keeps its draft while a mention is picked or dismissed", async () => {
  await open("/files");
  await page.getByRole("button", { name: /^Todo/ }).waitFor();
  await page.keyboard.press("Control+Shift+A");
  const input = page.getByRole("dialog").getByRole("textbox", { name: "Add a todo" });
  await input.pressSequentially("Read @Log");
  const option = page.getByRole("option", { name: /^Logic/ }).first();
  await option.waitFor();
  await input.press("Escape");
  await option.waitFor({ state: "detached" });
  assert.equal(await input.textContent(), "Read @Log");

  // A dismissed @ stays text, as in a note; the next one asks again.
  await input.pressSequentially("ic @Log");
  await option.click();
  await input.locator(".mention-chip", { hasText: "Logic" }).waitFor();
  await input.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal((await until(() => saved("Read @Logic @Logic"))).mentions[0].target.kind, "module");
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

  await retype(field, "Abandoned");
  await field.press("Escape");
  await field.waitFor({ state: "detached" });
  await row("Draft the proof").locator("[data-todo-title]").click();
  await retype(field, "");
  await field.press("Enter");
  await row("Draft the proof").locator("[data-todo-title]").waitFor();

  await row("Draft the proof").press("Enter");
  await retype(field, "Write the proof today");
  await field.press("Enter");
  await row("Write the proof").waitFor();
  assert.equal((await until(() => saved("Write the proof"))).due_on, dateKey());
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Write the proof");
});

test("an untouched title field leaves a rename made elsewhere alone", async () => {
  await seed({ title: "Old name" });
  await open("/todo");
  await row("Old name").locator("[data-todo-title]").click();
  const field = page.getByRole("textbox", { name: "Title" });
  await field.waitFor();
  await elsewhere("Old name", { title: "New name" });
  await row("New name").waitFor();
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
  // Anything written would have been sent before this.
  await row("New name").getByRole("checkbox").click();
  await until(async () => (await saved("New name"))?.completed_at);
  assert.equal(await saved("Old name"), undefined);
});

test("a title being typed stays put through a sync and settling, and is kept on leaving", async () => {
  await seed({ title: "Moved", due_on: dateKey() }, { title: "Checked" });
  await open("/files");
  await page.getByRole("button", { name: /^Todo/ }).click();
  const field = page.getByRole("textbox", { name: "Title" });

  await row("Moved").locator("[data-todo-title]").click();
  await retype(field, "Moved along");
  const before = await rects();
  await elsewhere("Moved", { due_on: dateKey(3) });
  await row("Moved").getByRole("button", { name: /^Date: / }).and(page.locator(":not([aria-label*='Today'])")).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await field.textContent(), "Moved along");
  assert.deepEqual(await rects(), before);
  await field.press("Enter");
  await page.getByRole("heading", { name: "Upcoming" }).waitFor();
  await until(() => saved("Moved along"));

  await row("Checked").getByRole("checkbox").click();
  await row("Checked").locator("[data-todo-title]").click();
  await retype(field, "Checked twice");
  // Longer than a checked row waits before it moves.
  await page.waitForTimeout(2200);
  assert.equal(await field.textContent(), "Checked twice");
  await page.goBack();
  await field.waitFor({ state: "detached" });
  await until(() => saved("Checked twice"));
});

test("a completion that fails to save unchecks itself, and a failed delete takes its Undo with it", async () => {
  await seed({ title: "Stays" });
  await open("/todo");
  await row("Stays").waitFor();
  await composer().pressSequentially("Added just before");
  await composer().press("Enter");
  await until(() => saved("Added just before"));
  try {
    failingSave = change => !!change.completed_at;
    await row("Stays").getByRole("checkbox").click();
    await page.getByText("Could not save todo").waitFor();
    await row("Stays").getByRole("checkbox", { checked: false }).waitFor();
    await page.getByText("Could not save todo").waitFor({ state: "detached" });
    failingSave = change => !!change.deleted;
    await row("Stays").focus();
    await page.keyboard.press("Delete");
    await page.getByText("Could not save todo").waitFor();
    await page.getByText("Todo deleted").waitFor({ state: "detached" });
    await row("Stays").waitFor();
    await row("Added just before").waitFor();
  } finally {
    failingSave = undefined;
  }
});

test("two clicks in a row, or a save that fails at once, leave the circle unchecked", async () => {
  await seed({ title: "Twice" });
  await open("/todo");
  const box = row("Twice").getByRole("checkbox");
  await box.waitFor();
  // Both clicks land before the page has heard of the first.
  await box.evaluate(box => { box.click(); box.click(); });
  await page.waitForTimeout(500);
  assert.equal(await box.getAttribute("aria-checked"), "false");
  assert.equal((await saved("Twice")).completed_at ?? null, null);

  await page.evaluate(() => { window.refuseSaves = true; });
  await box.click();
  await page.getByText("Could not save todo").waitFor();
  await row("Twice").getByRole("checkbox", { checked: false }).waitFor();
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
  assert.equal(await page.getByRole("button", { name: "Undo" }).evaluate(button => {
    const toaster = button.closest("[data-sonner-toaster]");
    return [toaster?.dataset.yPosition, toaster?.dataset.xPosition].join("-");
  }), "bottom-right");
  await page.getByRole("button", { name: "Undo" }).click();
  await row("Newer").waitFor();
  await until(async () => (await saved("Newer"))?.deleted === false);
});

test("Back restores the bottom of a scrolled Todo list after opening a source", async () => {
  await seed(
    { title: "Linked todo", module_id: moduleId, created_at: 1,
      source: { type: "heading", module_id: moduleId, heading_id: "proofs", label: "Logic > Proofs" } },
    ...Array.from({ length: 35 }, (_, index) => ({ title: `Practice exercise ${index + 1}` })),
    { title: "Finished todo", completed_at: Date.now() },
  );
  await open("/todo");
  const scroller = page.locator("main.app-scroll-container");
  const done = page.getByRole("button", { name: "Done", exact: true });
  await done.click();
  await row("Finished todo").waitFor();
  await page.waitForFunction(() => !document.querySelector("[data-todo-row='Finished todo']")?.parentElement.parentElement.getAnimations().length);
  const source = row("Linked todo").getByRole("button", { name: "Logic > Proofs" });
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

test("Back returns to a long position in a tall window", async () => {
  // More than the first batch of rows, in a window that needs them all to reach the end.
  await seed(...Array.from({ length: 91 }, (_, index) => ({ title: `Exercise ${index}` })));
  await open("/todo");
  await page.setViewportSize({ width: 1200, height: 2300 });
  await row("Exercise 0").waitFor();
  const scroller = page.locator("main.app-scroll-container");
  const before = await scroller.evaluate(list => { list.scrollTop = list.scrollHeight; return list.scrollTop; });
  assert.ok(before > 1000);
  await page.waitForTimeout(100);
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await row("Exercise 0").waitFor({ state: "detached" });
  await page.goBack();
  await row("Exercise 0").waitFor();
  await page.waitForTimeout(300);
  assert.equal(await scroller.evaluate(list => list.scrollTop), before);
});

test("a position Back cannot reach is taken when the list grows into it, and otherwise given up", async () => {
  await seed(...Array.from({ length: 91 }, (_, index) => ({ title: `Exercise ${index}` })));
  await open("/todo");
  await row("Exercise 0").waitFor();
  const scroller = page.locator("main.app-scroll-container");
  const scrolled = () => scroller.evaluate(list => list.scrollTop);
  const before = await scroller.evaluate(list => { list.scrollTop = list.scrollHeight; return list.scrollTop; });
  await page.waitForTimeout(100);
  const leave = async () => {
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await row("Exercise 90").waitFor({ state: "detached" });
  };
  const comeBack = async () => {
    await page.goBack();
    await row("Exercise 90").waitFor();
    await page.waitForTimeout(150);
  };
  // The last row growing makes the list taller without drawing it again.
  const grow = () => page.addStyleTag({ content: '[data-todo-row="Exercise 45"] { min-height: 3000px }' });
  await leave();
  for (let index = 0; index < 45; index++) await elsewhere(`Exercise ${index}`, { deleted: true });
  await page.waitForTimeout(300);

  await comeBack();
  assert.ok(await scrolled() < before);
  const tall = await grow();
  await page.waitForFunction(before => document.querySelector("main.app-scroll-container").scrollTop === before, before);

  // Left alone, the wait ends, and what grows later does not move the list.
  await leave();
  await tall.evaluate(style => style.remove());
  await comeBack();
  await page.waitForTimeout(1500);
  const clamped = await scrolled();
  const later = await grow();
  await page.waitForTimeout(300);
  assert.equal(await scrolled(), clamped);

  // Moved away with no wheel, key or press, as a scrollbar can be.
  await leave();
  await later.evaluate(style => style.remove());
  await comeBack();
  await scroller.evaluate(list => { list.scrollTop = 20; });
  await page.waitForTimeout(100);
  await call("save_todo", { todo: { id: "Added", title: "Added", created_at: Date.now() + 1000, deleted: false } });
  await page.evaluate(() => window.todosChanged());
  await row("Added").waitFor();
  await page.waitForTimeout(300);
  assert.ok(await scrolled() < 200, `pulled back to ${await scrolled()}`);
});

test("a new todo that could not be saved is offered again with everything it had", async () => {
  await open(`/${moduleId}`);
  await page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." }).click();
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  await page.evaluate(() => { window.refuseSaves = true; });
  await page.keyboard.press("Control+Shift+A");
  const input = page.getByRole("dialog").getByRole("textbox", { name: "Add a todo" });
  await input.fill("Check the proof tomorrow");
  await input.press("Enter");
  const again = page.getByRole("button", { name: "Try again" });
  await again.waitFor();
  // Longer than a message that leaves by itself.
  await page.waitForTimeout(4500);
  await page.evaluate(() => { window.refuseSaves = false; });
  await again.click();
  const todo = await until(() => saved("Check the proof"));
  assert.deepEqual([todo.due_on, todo.module_id, todo.source?.type, todo.source?.heading_id],
    [dateKey(1), moduleId, "heading", "proofs"]);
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
  const input = page.getByRole("dialog").getByRole("textbox", { name: "Add a todo" });
  await input.waitFor();
  await page.locator("[data-todo-place]", { hasText: "Logic > Proofs" }).waitFor();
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

test("undo after adding from the slash menu never brings the command back", async () => {
  await open(`/${moduleId}`);
  const paragraph = page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." });
  const text = () => page.evaluate(() => document.querySelector(".tiptap").editor.state.doc.textContent);
  // Longer than the pause that starts a new undo step.
  const pause = () => page.waitForTimeout(700);
  await paragraph.click();
  await page.keyboard.press("End");
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  const original = await text();
  const count = await page.evaluate(() => document.querySelector(".tiptap").editor.state.doc.childCount);
  await page.keyboard.type(" Indeed.");
  await pause();
  await page.keyboard.press("Enter");
  await pause();
  // Typed with a pause inside, so it spans two undo steps.
  await page.keyboard.type("/rem");
  await pause();
  await page.keyboard.type("ind");
  await page.getByRole("option", { name: /Add to Todo/ }).waitFor();
  await pause();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("textbox", { name: "Add a todo" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  // The command never returns. On this line made for it, the first press only
  // removes the empty text node, which stays because another device may type in it.
  const lines = () => page.evaluate(() => document.querySelector(".tiptap").editor.state.doc.childCount);
  const seen = [];
  for (const key of ["Control+Z", "Control+Z", "Control+Z", "Control+Shift+Z", "Control+Shift+Z"]) {
    await page.keyboard.press(key);
    seen.push([await lines(), await text()]);
  }
  const added = `${original} Indeed.`;
  assert.deepEqual(seen, [[count + 1, added], [count, added], [count, original], [count, added], [count + 1, added]]);
});

// The note as the core holds it.
async function savedNote() {
  const { state, updates } = await call("get_content", { moduleId });
  const doc = new Y.Doc();
  for (const bytes of [state, ...updates.map(update => update.bytes)]) if (bytes.length) Y.applyUpdate(doc, Uint8Array.from(bytes));
  return doc;
}

const commandText = doc => doc.getXmlFragment("default").toArray().map(line => line.firstChild)
  .find(text => text?.toString().includes("/remind"));

test("adding to Todo keeps what another device typed on the command's line", async () => {
  await open(`/${moduleId}`);
  const paragraph = page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." });
  await paragraph.click();
  await page.keyboard.press("End");
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  await page.keyboard.press("Enter");
  await page.keyboard.type("/remind");
  await page.getByRole("option", { name: /Add to Todo/ }).waitFor();
  // The other device has the command, and types on after it while offline.
  const other = await until(async () => { const doc = await savedNote(); return commandText(doc) && doc; });
  commandText(other).insert("/remind".length, " the milk");
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("textbox", { name: "Add a todo" }).waitFor();
  await until(async () => !commandText(await savedNote()));
  const merged = await savedNote();
  Y.applyUpdate(merged, Y.encodeStateAsUpdate(other));
  assert.match(merged.getXmlFragment("default").toString(), / the milk/);
});

test("quick capture from the palette returns to the note, and a backward selection stays backward", async () => {
  await seed({ title: "Select these words" });
  await open(`/${moduleId}`);
  const paragraph = page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." });
  await paragraph.click();
  await page.waitForFunction(() => document.querySelector(".tiptap").editor.view.hasFocus());
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Add a todo" }) });
  await page.keyboard.press("Control+K");
  await page.getByRole("combobox").fill("Add todo");
  await page.getByRole("option", { name: /Add todo/ }).click();
  await dialog.waitFor();
  await dialog.locator("[data-todo-place]", { hasText: "Logic > Proofs" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.classList.contains("ProseMirror"));

  await page.getByRole("button", { name: /^Todo/ }).click();
  await row("Select these words").waitFor();
  const ends = () => page.evaluate(() => [getSelection().anchorOffset, getSelection().focusOffset]);
  await page.evaluate(() => {
    document.activeElement.blur();
    const words = document.querySelector("[data-todo-title]").firstChild;
    getSelection().setBaseAndExtent(words, 12, words, 7);
  });
  await page.keyboard.press("Control+Shift+A");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => !getSelection().isCollapsed);
  assert.deepEqual(await ends(), [12, 7]);
});

test("adding from the note's menus leaves nothing in the note", async () => {
  await open(`/${moduleId}`);
  const paragraph = page.locator(".tiptap[contenteditable=true] p", { hasText: "Assume the negation." });
  const input = page.getByRole("dialog").getByRole("textbox", { name: "Add a todo" });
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
  assert.match(await input.textContent(), /^Assume the negation\./);
  await closed();
  assert.deepEqual(await note(), selected);
});

test("deadlines wait for their setting, bring a todo into Today and never move its date", async () => {
  await seed({ title: "Hand in essay", due_on: dateKey(5), deadline_on: dateKey(-1) });
  await open("/todo");
  await row("Hand in essay").waitFor();
  await page.getByRole("heading", { name: "Upcoming" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Deadline/ }).count(), 0);
  const count = page.getByLabel("1 due", { exact: true });
  assert.equal(await count.count(), 0);

  const setDeadlines = async on => {
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Todo" }).click();
    const toggle = page.getByRole("switch", { name: "Deadlines" });
    assert.equal(await toggle.getAttribute("aria-checked"), String(!on));
    await toggle.click();
    await page.getByRole("switch", { name: "Deadlines", checked: on }).waitFor();
    await page.locator('[data-sidebar="menu-button"]', { hasText: "Todo" }).click();
  };
  await setDeadlines(true);
  await row("Hand in essay").waitFor();
  await page.getByRole("heading", { name: "Today" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Upcoming" }).count(), 0);
  assert.match(await row("Hand in essay").getByRole("button", { name: /^Deadline: / }).getAttribute("class"), /text-destructive/);
  // It is still planned for the later day, and says so.
  assert.equal(await row("Hand in essay").getByRole("button", { name: /^Date: / }).evaluate(button => getComputedStyle(button).opacity), "1");
  assert.equal((await saved("Hand in essay")).due_on, dateKey(5));
  await count.waitFor();

  // A new todo takes both.
  await composer().pressSequentially("Register for exam");
  await page.locator("[data-todo-composer]").getByRole("button", { name: "Deadline" }).click();
  await page.getByRole("dialog", { name: "Deadline" }).getByRole("button", { name: /^Tomorrow/ }).click();
  await page.locator("[data-todo-composer]").getByRole("button", { name: /^Deadline: / }).waitFor();
  await composer().press("Enter");
  const added = await until(() => saved("Register for exam"));
  assert.deepEqual([added.due_on, added.deadline_on], [undefined, dateKey(1)]);

  // What each row shows ends at the right edge, with no gap between a deadline and its date.
  await composer().pressSequentially("Next");
  const ends = await page.locator("[data-todo-composer], [data-todo-row]").evaluateAll(rows => rows.map(row => {
    const shown = [...row.querySelectorAll('button[aria-label^="Deadline"], button[aria-label^="Date"]')]
      .filter(button => getComputedStyle(button).opacity === "1").map(button => button.getBoundingClientRect()).sort((a, b) => a.x - b.x);
    return { end: Math.round(shown.at(-1).right), gap: shown[1] ? Math.round(shown[1].left - shown[0].right) : 0 };
  }));
  assert.equal(ends.length, 3);
  assert.equal(new Set(ends.map(({ end }) => end)).size, 1, `rows end at ${JSON.stringify(ends)}`);
  assert.ok(ends.every(({ gap }) => gap <= 4), `gaps of ${JSON.stringify(ends)}`);
  await composer().fill("");

  // The menu opens the same picker, and undo puts the deadline back.
  await row("Register for exam").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Deadline" }).click();
  await page.getByRole("dialog", { name: "Deadline" }).getByRole("button", { name: "No deadline" }).click();
  await until(async () => !(await saved("Register for exam")).deadline_on);
  // The keys belong to the picker until it has closed.
  await page.getByRole("dialog", { name: "Deadline" }).waitFor({ state: "detached" });
  await row("Register for exam").focus();
  await page.keyboard.press("Control+z");
  await until(async () => (await saved("Register for exam")).deadline_on === dateKey(1));

  await setDeadlines(false);
  await page.getByRole("heading", { name: "Upcoming" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Deadline/ }).count(), 0);
  assert.equal((await saved("Hand in essay")).deadline_on, dateKey(-1));
});
