import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { browserHarness } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);

test("a pointer drop in Files moves the row to the indicated edge and keeps Files open", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1040, height: 660 } });
    const modules = [{ id: "algebra", name: "Algebra" }, { id: "geometry", name: "Geometry" }];
    const file = (id, name, module, pageCount) => ({
      id, name: name + ".pdf", moduleId: module.id, moduleName: module.name,
      size: 1000, pageCount, available: true, kind: "pdf", contentId: id, createdAt: 0,
    });
    const first = file("first", "Lecture notes", modules[0], 18);
    const second = file("second", "Problem set", modules[1], 6);
    const third = file("third", "Exam review", modules[0], 12);
    const fourth = file("fourth", "Practice exam", modules[1], 9);
    let documents = [first, second, third, fourth];
    const moves = [];
    await page.route("**/files-test-core", async route => {
      const { command, args } = route.request().postDataJSON();
      if (command === "move_document") {
        moves.push(args);
        const moved = documents.find(doc => doc.id === args.id);
        documents = documents.filter(doc => doc.id !== args.id);
        const target = documents.findIndex(doc => doc.id === args.targetId);
        documents.splice(target + Number(args.after), 0, moved);
      }
      const result = command === "modules" ? modules
        : command === "list_documents" ? documents
        : command.startsWith("plugin:") ? 0
        : ["file_folder_items", "sidebar_items", "due_counts", "unindexed_card_modules", "unindexed_modules"].includes(command) ? []
        : null;
      await route.fulfill({ json: result });
    });
    await page.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        const response = await fetch("/files-test-core", { method: "POST", body: JSON.stringify({ command, args }) });
        return response.json();
      } } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/files`;
    const pause = async () => { if (process.env.PROOF_DIR) await page.waitForTimeout(950); };
    await page.goto(`${url}?module=algebra`);
    const list = page.getByRole("list", { name: "Files", exact: true });
    const dragToEdge = async (source, target) => {
      await source.waitFor();
      const from = await source.boundingBox();
      const to = await target.boundingBox();
      await page.mouse.move(from.x + 90, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 220, to.y + to.height / 4, { steps: 18 });
      await target.locator("xpath=ancestor::li[1]").locator("[data-file-drop-indicator]").waitFor();
    };
    const lectureNotes = list.getByRole("button", { name: /^Lecture notes/ });
    const examReview = list.getByRole("button", { name: /^Exam review/ });
    await lectureNotes.waitFor();
    // A remembered preview moved to Geometry while Algebra was closed.
    await page.evaluate(() => localStorage.setItem("files-preview:module:algebra", "second"));
    await page.reload();
    await lectureNotes.waitFor();
    await page.waitForFunction(() => !localStorage.getItem("files-preview:module:algebra"));
    assert.equal(await page.getByRole("button", { name: "Close preview" }).count(), 0);
    await dragToEdge(lectureNotes, examReview);
    await page.mouse.up();
    await list.locator("[data-file-drop-indicator]").waitFor({ state: "detached" });
    await page.goto(url);
    const region = name => page.getByRole("region", { name, exact: true });
    await region("Geometry").getByRole("button", { name: /^Practice exam/ }).waitFor();
    assert.deepEqual(await region("Algebra").getByRole("button", { name: /pages$/ }).allTextContents(), [
      "Lecture notes18 pages", "Exam review12 pages",
    ]);
    assert.deepEqual(moves, []);

    await page.goto(`${url}?module=algebra`);
    const source = list.getByRole("button", { name: /^Exam review/ });
    const target = list.getByRole("button", { name: /^Lecture notes/ });
    await source.waitFor();
    await pause();
    await dragToEdge(source, target);
    if (process.env.PROOF_DIR) {
      await pause();
      await page.screenshot({ path: `${process.env.PROOF_DIR}/drop-light.png` });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor();
      await page.screenshot({ path: `${process.env.PROOF_DIR}/drop-dark.png` });
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await page.locator("html:not(.dark)").waitFor();
    }
    await page.mouse.up();
    await list.getByRole("button").first().filter({ hasText: "Exam review" }).waitFor();
    await pause();
    assert.deepEqual(moves, [{ id: "third", targetId: "first", after: false }]);
    assert.equal(new URL(page.url()).pathname.replace(/\/$/, ""), "/files");
    await page.goto(url);
    await region("Algebra").getByRole("button").first().filter({ hasText: "Exam review" }).waitFor();
    assert.deepEqual(await region("Algebra").getByRole("button", { name: /pages$/ }).allTextContents(), [
      "Exam review12 pages", "Lecture notes18 pages",
    ]);
    assert.deepEqual(await region("Geometry").getByRole("button", { name: /pages$/ }).allTextContents(), [
      "Problem set6 pages", "Practice exam9 pages",
    ]);
    await pause();
    await page.goto(`${url}?module=algebra`);
    await list.getByRole("button").first().filter({ hasText: "Exam review" }).waitFor();
    assert.equal(await list.getByRole("button", { name: /pages$/ }).count(), 2);
    assert.equal(await list.getByRole("button", { name: /^Actions for / }).count(), 2);
    await pause();
    await page.close();
  } finally {
    await server.close();
  }
});

function startFilesCore(args = []) {
  const workspace = fileURLToPath(new URL("../../../", import.meta.url));
  execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], {
    cwd: workspace, env: { ...process.env, CARGO_BUILD_JOBS: "4" }, stdio: "pipe",
  });
  const core = spawn(`${workspace}/target/debug/examples/command-harness`, args, { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(core, "exit");
  const pending = [];
  createInterface({ input: core.stdout }).on("line", line => {
    const { value, error } = JSON.parse(line);
    const { resolve, reject } = pending.shift();
    if (error) reject(new Error(error.message));
    else resolve(value);
  });
  const call = (command, args) => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    core.stdin.write(JSON.stringify({ command, args: args ?? {} }) + "\n");
  });
  return { call, close: async () => { core.stdin.end(); await exited; } };
}

test("Files keeps empty module headings hidden and moves a selected PDF batch via the picker and pointer", async () => {
  const core = startFilesCore(["--question-bank-dev"]);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    const source = await core.call("create_module", { name: "Algebra" });
    const empty = await core.call("create_module", { name: "Geometry" });
    const target = await core.call("create_module", { name: "Statistics" });
    const add = async (moduleId, title) => (await core.call("add_document_bytes", {
      moduleId, name: title + ".pdf", bytes: [...Buffer.from("%PDF-1.7")],
    })).id;
    const first = await add(source, "Introduction");
    const second = await add(source, "Review");
    const anchor = await add(target, "Practice");
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1040, height: 700 } });
    page.setDefaultTimeout(8000);
    page.setDefaultNavigationTimeout(30_000);
    await page.exposeFunction("coreCall", core.call);
    await page.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: (command, args) =>
        command === "plugin:app|version" ? "0.0.0" : command.startsWith("plugin:") ? 0 : window.coreCall(command, args),
      } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/files`;
    await page.goto(url);
    const section = name => page.getByRole("region", { name, exact: true });
    const row = (name, title) => section(name).getByRole("button").filter({ has: page.getByText(title, { exact: true }) });
    // The database can report the new order while the optimistic rows are
    // still refreshing and the drag sensor is releasing its click capture.
    const waitForMove = () => page.locator('button[aria-label="New folder"]:enabled').first().waitFor();
    // The sticky line at the top of the view, not one passed on the way there.
    const topIndicator = page.locator("[data-files-view] .sticky [data-file-drop-indicator]");
    const selectBatch = async name => {
      await row(name, "Introduction").click({ modifiers: ["Shift"] });
      await row(name, "Review").click({ modifiers: ["Shift"] });
    };
    const drag = async (from, to, fraction) => {
      await from.waitFor();
      await to.waitFor();
      const start = await from.boundingBox();
      const end = await to.boundingBox();
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(start.x + start.width / 2 + 12, start.y + start.height / 2, { steps: 4 });
      await page.mouse.move(end.x + end.width / 2, end.y + end.height * fraction, { steps: 18 });
      await page.locator('[data-file-drop-indicator="true"]').waitFor();
      await page.mouse.up();
    };
    // Polled here: waitForFunction takes an async predicate's promise as true and never waits.
    // A null module means Unassigned; list_documents itself returns every file for it.
    const expectOrder = async (moduleId, ids) => {
      const deadline = Date.now() + 8000;
      let actual;
      do {
        actual = (await core.call("list_documents", { moduleId }))
          .filter(doc => (doc.moduleId || null) === moduleId).map(doc => doc.id);
        if (String(actual) === String(ids)) return;
        await page.waitForTimeout(50);
      } while (Date.now() < deadline);
      assert.deepEqual(actual, ids);
    };
    await row("Algebra", "Review").waitFor();
    assert.equal(await section("Geometry").count(), 0);
    await selectBatch("Algebra");
    await row("Algebra", "Review").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Geometry", exact: true }).click();
    await expectOrder(empty, [first, second]);
    // Reload to check that the next drag starts from persisted ownership.
    await page.reload();
    await selectBatch("Geometry");
    await drag(row("Geometry", "Review"), row("Statistics", "Practice"), .25);
    await expectOrder(target, [first, second, anchor]);
    await waitForMove();
    await row("Statistics", "Introduction").waitFor();
    await row("Statistics", "Introduction").hover();
    await row("Statistics", "Introduction").click();
    await page.getByRole("button", { name: "Close preview" }).waitFor();
    await row("Statistics", "Introduction").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Unassigned", exact: true }).click();
    await row("Unassigned", "Introduction").waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Close preview" }).waitFor();
    await row("Unassigned", "Introduction").waitFor();
    assert.equal(new URL(page.url()).pathname.replace(/\/$/, ""), "/files");
    // The top of a focused module must accept an ownership-removing pointer drop.
    await row("Unassigned", "Introduction").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Statistics", exact: true }).click();
    await expectOrder(target, [second, anchor, first]);
    await page.goto(`${url}?module=${target}`);
    const focusedRow = page.getByRole("list", { name: "Files", exact: true }).getByRole("button").filter({ has: page.getByText("Introduction", { exact: true }) });
    await focusedRow.waitFor();
    const from = await focusedRow.boundingBox();
    const viewport = await page.locator("[data-files-view] .app-scroll-container").boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2, { steps: 4 });
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + 12, { steps: 18 });
    await topIndicator.waitFor();
    await page.mouse.up();
    await expectOrder(null, [first]);
    await row("Unassigned", "Introduction").waitFor();
    assert.equal(new URL(page.url()).searchParams.has("module"), false);
    // The same top target stays in the viewport when All Files is scrolled.
    let last;
    for (let i = 0; i < 18; i++) last = await add(target, `Extra ${i}`);
    await page.reload();
    const lastRow = row("Statistics", "Extra 17");
    await lastRow.scrollIntoViewIfNeeded();
    const scroller = page.locator("[data-files-view] .app-scroll-container");
    assert.ok(await scroller.evaluate(element => element.scrollTop) > 0);
    const lastBox = await lastRow.boundingBox();
    const scrolledViewport = await scroller.boundingBox();
    await page.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lastBox.x + lastBox.width / 2 + 12, lastBox.y + lastBox.height / 2, { steps: 4 });
    await page.mouse.move(scrolledViewport.x + scrolledViewport.width / 2, scrolledViewport.y + 12, { steps: 18 });
    // Hold until the list has auto-scrolled up: the drop line must still be there.
    await page.waitForFunction(() => document.querySelector("[data-files-view] .app-scroll-container").scrollTop === 0);
    await topIndicator.waitFor();
    await page.mouse.up();
    await expectOrder(null, [last, first]);
    await waitForMove();
    await page.reload();
    await row("Unassigned", "Extra 17").waitFor();
  } finally {
    await browser?.close();
    await server.close();
    await core.close();
  }
});

test("Files keeps nested folders and folds after reload, and confirms deletion of a folder's contents", async t => {
  const { call, close } = startFilesCore();
  let server;
  try {
    const moduleId = await call("create_module", { name: "Algebra" });
    for (const [name, pageCount] of [["Lecture notes", 18], ["Problem set", 6], ["Exam review", 12]]) {
      const { id } = await call("add_document_bytes", {
        moduleId, name: name + ".pdf", bytes: [...Buffer.from("%PDF-1.7")],
      });
      await call("set_document_page_count", { id, pageCount });
    }
    server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
    await server.listen();
    const browser = await webkit.launch();
    const context = await browser.newContext({ viewport: { width: 1040, height: 660 }, colorScheme: "light", reducedMotion: "reduce" });
    await context.exposeFunction("coreCall", call);
    await context.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: (command, args) => {
        if (command === "plugin:app|version") return "0.0.0";
        if (command.startsWith("plugin:")) return 0;
        return window.coreCall(command, args);
      } } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/files?module=${moduleId}`;
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(url);
    const folderButton = (name, expanded, window = page) => window.getByRole("button", { name, exact: true, expanded });
    const action = async (folder, name) => {
      await page.getByRole("button", { name: `Actions for ${folder}`, exact: true }).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const saveName = async (name, action = "Create") => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Name").fill(name);
      await dialog.getByRole("button", { name: action, exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await folderButton(name, true).waitFor();
    };
    const newRoot = async name => {
      await page.getByRole("button", { name: "New folder", exact: true }).click();
      await saveName(name);
    };
    const contextNewFolder = async name => {
      await page.getByRole("menuitem", { name: "New folder", exact: true }).click();
      await saveName(name);
    };
    const files = page.getByRole("list", { name: "Files", exact: true });
    await newRoot("Linear Algebra");
    await folderButton("Linear Algebra", true).click({ button: "right" });
    const folderMenu = page.getByRole("menu");
    await folderMenu.getByRole("menuitem", { name: "Rename", exact: true }).waitFor();
    if (process.env.FILES_CONTEXT_PROOF_DIR) {
      await page.screenshot({ animations: "disabled", path: `${process.env.FILES_CONTEXT_PROOF_DIR}/files-context-light.png` });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor();
      await page.screenshot({ animations: "disabled", path: `${process.env.FILES_CONTEXT_PROOF_DIR}/files-context-dark.png` });
      await page.emulateMedia({ colorScheme: "light" });
      await page.locator("html:not(.dark)").waitFor();
    }
    await contextNewFolder("Week 1");
    await action("Week 1", "Rename");
    await saveName("Lecture PDFs", "Rename");
    const bounds = await files.boundingBox();
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height + 50, { button: "right" });
    await contextNewFolder("Archive");

    const nested = files.getByRole("list", { name: "Linear Algebra", exact: true });
    const lectures = nested.getByRole("list", { name: "Lecture PDFs", exact: true });
    const link = (within, name) => within.getByRole("button", { name: new RegExp("^" + name) });
    const below = await files.boundingBox();
    await page.mouse.click(below.x + below.width / 2, below.y + below.height + 50, { button: "right" });
    await contextNewFolder("Loose PDFs");
    await files.locator(":scope > li").getByRole("button", { name: "Loose PDFs", exact: true }).waitFor();
    const drag = async (source, target) => {
      await source.waitFor();
      const from = await source.boundingBox();
      const y = from.y + from.height / 2;
      await page.mouse.move(from.x + 80, y);
      await page.mouse.down();
      await page.mouse.move(from.x + 105, y, { steps: 6 });
      await target.waitFor();
      const to = await target.boundingBox();
      await page.mouse.move(to.x + 100, to.y + to.height / 2, { steps: 18 });
      await page.locator("[data-file-folder-drop]").filter({ hasText: await target.textContent() }).waitFor();
      await page.mouse.up();
    };
    const folderTarget = name => folderButton(name, true).locator("..");
    await drag(link(files, "Lecture notes"), folderTarget("Lecture PDFs"));
    await link(lectures, "Lecture notes").waitFor();
    const lastRoot = link(files, "Exam review");
    const from = await link(lectures, "Lecture notes").boundingBox();
    const rootEdge = await files.boundingBox();
    await page.mouse.move(from.x + 80, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 110, from.y + from.height / 2, { steps: 6 });
    await page.mouse.move(rootEdge.x + 100, rootEdge.y + rootEdge.height + 9, { steps: 18 });
    const marker = files.locator("[data-file-drop-indicator]");
    await marker.waitFor();
    const edge = await lastRoot.boundingBox();
    assert.ok(Math.abs((await marker.boundingBox()).y - (edge.y + edge.height)) <= 2);
    await page.mouse.up();
    await marker.waitFor({ state: "detached" });
    await link(lectures, "Lecture notes").waitFor({ state: "detached" });
    await files.locator(":scope > li").last().getByRole("button", { name: /^Lecture notes/ }).waitFor();
    await drag(link(files, "Lecture notes"), folderTarget("Lecture PDFs"));
    await link(lectures, "Lecture notes").waitFor();

    // A file's menu acts on the file; new folders come from folders or empty space.
    await link(lectures, "Lecture notes").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open", exact: true }).waitFor();
    assert.equal(await page.getByRole("menuitem", { name: "New folder", exact: true }).count(), 0);
    await page.keyboard.press("Escape");
    await page.getByRole("menuitem", { name: "Open", exact: true }).waitFor({ state: "detached" });
    await action("Lecture PDFs", "New folder");
    await saveName("Temporary");
    await lectures.getByRole("button", { name: "Temporary", exact: true }).waitFor();
    await drag(link(files, "Problem set"), folderTarget("Temporary"));
    await link(page.getByRole("list", { name: "Temporary", exact: true }), "Problem set").waitFor();
    await action("Temporary", "Delete folder only");
    await folderButton("Temporary", true).waitFor({ state: "detached" });
    await link(lectures, "Problem set").waitFor();
    await drag(link(files, "Exam review"), folderTarget("Archive"));
    await link(page.getByRole("list", { name: "Archive", exact: true }), "Exam review").waitFor();

    const other = await context.newPage();
    other.setDefaultTimeout(8000);
    await other.goto(url);
    await folderButton("Archive", true, other).waitFor();
    await folderButton("Archive", true).click();
    await folderButton("Archive", false, other).waitFor();
    await page.reload();
    await folderButton("Archive", false).waitFor();
    await link(lectures, "Lecture notes").waitFor();
    await link(lectures, "Problem set").waitFor();
    assert.equal(await link(files, "Exam review").count(), 0);
    if (process.env.FILES_PROOF_DIR) {
      await page.locator("html:not(.dark)").waitFor();
      await page.screenshot({ animations: "disabled", path: `${process.env.FILES_PROOF_DIR}/file-folders-light.png` });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor();
      await page.screenshot({ animations: "disabled", path: `${process.env.FILES_PROOF_DIR}/file-folders-dark.png` });
    }

    await action("Lecture PDFs", "New folder");
    await saveName("Week 1");
    await action("Week 1", "New folder");
    await saveName("Exercises");
    await drag(link(lectures, "Problem set"), folderTarget("Exercises"));
    const exercises = page.getByRole("list", { name: "Exercises", exact: true });
    await link(exercises, "Problem set").waitFor();

    const geometry = await call("create_module", { name: "Geometry" });
    const { id: extraPdf } = await call("add_document_bytes", {
      moduleId: geometry, name: "Worked examples.pdf", bytes: [...Buffer.from("%PDF-1.7")],
    });
    const folders = await call("file_folder_items");
    const exercisesId = folders.find(item => item.kind === "folder" && item.name === "Exercises").id;
    await call("save_file_folder_item", { item: {
      kind: "placement", id: extraPdf, folder_id: exercisesId, sort_order: 0,
    } });
    await page.goto(url);
    await link(exercises, "Problem set").waitFor();
    await folderButton("Week 1", true).click();
    await folderButton("Week 1", false).waitFor();

    const deleteLabel = "Delete with contents";
    const confirmation = page.getByRole("dialog", { name: "Delete “Lecture PDFs” and its contents?" });
    const capture = async name => {
      if (!process.env.FILES_PROOF_DIR) return;
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.locator(colorScheme === "dark" ? "html.dark" : "html:not(.dark)").waitFor();
        await page.screenshot({ animations: "disabled", path: `${process.env.FILES_PROOF_DIR}/${name}-${colorScheme}.png` });
      }
    };
    const deletion = page.getByRole("menuitem", { name: deleteLabel, exact: true });
    await folderButton("Lecture PDFs", true).click({ button: "right" });
    await deletion.waitFor();
    await capture("delete-folder-menu");
    await deletion.click();
    await confirmation.getByText(/3 files and 2 subfolders/).waitFor();
    await capture("delete-folder-confirmation");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await confirmation.waitFor({ state: "hidden" });
    await folderButton("Week 1", false).click();
    await link(exercises, "Problem set").waitFor();
    await link(lectures, "Lecture notes").waitFor();

    await action("Lecture PDFs", deleteLabel);
    await confirmation.getByText(/3 files and 2 subfolders/).waitFor();
    await confirmation.getByRole("button", { name: "Delete folder and contents" }).click();
    await confirmation.waitFor({ state: "hidden" });
    await page.goto(url);
    await folderButton("Archive", false).click();
    await link(files, "Exam review").waitFor();
    assert.deepEqual(await files.getByRole("button", { name: /pages$/ }).allTextContents(), ["Exam review12 pages"]);
    const deletedNames = ["Exercises", "Lecture PDFs", "Week 1"];
    assert.deepEqual((await call("file_folder_items"))
      .filter(item => item.kind === "folder" && item.deleted && deletedNames.includes(item.name))
      .map(item => item.name).sort(), deletedNames);
    await folderButton("Linear Algebra", true).waitFor();

    const addPdf = async name => (await call("add_document_bytes", {
      moduleId, name: name + ".pdf", bytes: [...Buffer.from("%PDF-1.7")],
    })).id;
    const addFolder = (id, name, parent_id = null) => call("save_file_folder_item", {
      item: { kind: "folder", id, name, parent_id, sort_order: 0, deleted: false },
    });
    const placePdf = (id, folder_id) => call("save_file_folder_item", {
      item: { kind: "placement", id, folder_id, sort_order: 0 },
    });
    const confirmDeletion = async folder => {
      await page.goto(url);
      await action(folder, deleteLabel);
      return page.getByRole("dialog", { name: `Delete “${folder}” and its contents?` });
    };
    const submitDeletion = dialog => dialog.getByRole("button", { name: "Delete folder and contents" }).click();
    const deletionState = async () => ({
      pdfs: (await call("list_documents")).map(doc => doc.id),
      folders: await call("file_folder_items"),
    });

    await t.test("a worksheet-retained PDF blocks deletion of the entire folder", async () => {
      await addFolder("retained", "Worksheet PDFs");
      await addFolder("retained-subfolder", "Worksheet sources", "retained");
      const loose = await addPdf("Unreferenced source");
      const retained = await addPdf("Worksheet source");
      await placePdf(loose, "retained");
      await placePdf(retained, "retained-subfolder");
      await call("question_bank_edit", {
        moduleId,
        edit: { kind: "newQuestion", crop: {
          sourcePdfFileId: retained, pageIndex: 0, rect: [0.1, 0.2, 0.3, 0.4], rotation: 0, pixelSize: [1, 1],
          bytes: [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1cAAAAASUVORK5CYII=", "base64")],
        } },
      });
      const before = await deletionState();
      const dialog = await confirmDeletion("Worksheet PDFs");
      await dialog.getByText(/2 files and 1 subfolder/).waitFor();
      await submitDeletion(dialog);
      const alert = dialog.getByRole("alert");
      await alert.filter({ hasText: /retained by module content/ }).waitFor();
      assert.deepEqual(await deletionState(), before, "all PDFs and folders survive a retention error");
      await alert.filter({ hasText: /Worksheet source\.pdf/ }).waitFor();
      assert.ok(await call("document_path", { id: loose }));
    });

    await t.test("a same-count membership swap requires a new confirmation before deleting", async () => {
      await addFolder("changing", "Changing folder");
      const outgoing = await addPdf("Outgoing source");
      const incoming = await addPdf("Incoming source");
      await placePdf(outgoing, "changing");
      const dialog = await confirmDeletion("Changing folder");
      await dialog.getByText(/1 file and 0 subfolders/).waitFor();
      await placePdf(outgoing, null);
      await placePdf(incoming, "changing");
      const before = await deletionState();
      await submitDeletion(dialog);
      await page.waitForFunction(() => {
        const openDialog = document.querySelector('[role="dialog"]');
        return !openDialog || openDialog.textContent.includes("Review the updated counts");
      });
      assert.deepEqual(await deletionState(), before, "the stale confirmation deletes nothing");
      await dialog.getByText(/Review the updated counts/).waitFor();
      await dialog.getByText(/1 file and 0 subfolders/).waitFor();

      await addFolder("incoming-subfolder", "Incoming subfolder", "changing");
      const beforeSubfolderChange = await deletionState();
      await submitDeletion(dialog);
      await dialog.getByText(/1 file and 1 subfolder/).waitFor();
      assert.deepEqual(await deletionState(), beforeSubfolderChange, "a subfolder change also deletes nothing");

      await submitDeletion(dialog);
      await dialog.waitFor({ state: "hidden" });
      const after = await deletionState();
      assert.ok(after.pdfs.includes(outgoing));
      assert.ok(!after.pdfs.includes(incoming));
      assert.equal(after.folders.find(item => item.id === "changing").deleted, true);
      assert.equal(after.folders.find(item => item.id === "incoming-subfolder").deleted, true);
    });
  } finally {
    await server?.close();
    await close();
  }
});

test("Document and presentation imports keep neutral labels and original extensions through rename and deletion", async () => {
  const { readFile, mkdir } = await import("node:fs/promises");
  const slidesBytes = [...await readFile(new URL("./fixtures/presentation/sample.pptx", import.meta.url))];
  const legacy = (await readFile(new URL("./fixtures/doc-import/word97-sample.doc", import.meta.url))).toString("base64");
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error", plugins: [{ name: "word-boundary", enforce: "pre", resolveId(source) { if (source === "@/components/word-editor" || source.endsWith("/src/components/word-editor")) return "\0word-boundary"; }, load(id) { if (id === "\0word-boundary") return 'import React from "react"; export function WordEditor({doc, trailing}) { return React.createElement("div", {"data-word-editor":doc.id}, doc.name, trailing); }'; } }] });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    page.setDefaultTimeout(4000);
    page.setDefaultNavigationTimeout(30_000);
    let docs = [], picked = 0;
    const added = [];
    const contents = new Map();
    const record = name => ({ id: crypto.randomUUID(), name, kind: name.endsWith(".pptx") ? "pptx" : "docx", contentId: "content", moduleId: "notes", moduleName: "Notes", size: 100, available: true, pageCount: null, createdAt: 0 });
    await page.route("**/word-files-core", async route => {
      const { command, args } = route.request().postDataJSON();
      let result = null;
      if (command === "modules") result = [{ id: "notes", name: "Notes" }];
      else if (command === "list_documents") result = docs;
      else if (command === "pick_documents") {
        if (picked++ === 0) { const doc = record("Picked.docx"); docs.push(doc); result = [{ Ok: { kind: "document", document: doc } }]; }
        else result = [{ Ok: { kind: "legacy_doc", name: "Legacy.doc", base64: legacy } }];
      } else if (command === "add_document_bytes") { added.push(args); result = record(args.name); docs.push(result); contents.set(result.id, Buffer.from(args.bytes).toString("base64")); }
      else if (command === "read_document_content") result = { contentId: "content", base64: contents.get(args.id) };
      else if (command === "rename_document") docs.find(doc => doc.id === args.id).name = args.name;
      else if (command === "delete_document") docs = docs.filter(doc => doc.id !== args.id);
      else if (["file_folder_items", "sidebar_items", "due_counts", "unindexed_card_modules", "unindexed_modules"].includes(command)) result = [];
      else if (command.startsWith("plugin:")) result = 0;
      await route.fulfill({ json: result });
    });
    await page.addInitScript(() => {
      // This scenario also opens the Mac desktop's split document destination.
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => (await fetch("/word-files-core", { method: "POST", body: JSON.stringify({ command, args }) })).json() } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/files?module=notes`;
    await page.goto(url);
    const list = page.getByRole("list", { name: "Files", exact: true });
    const createFile = async name => {
      await page.getByRole("button", { name: "Create or add files", exact: true }).click();
      await page.getByRole("menuitem", { name: "New presentation", exact: true }).waitFor();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    await createFile("Add files…");
    await list.getByRole("button", { name: /^Picked/ }).waitFor();
    assert.match(await list.textContent(), /PickedDocument/);
    await createFile("Add files…");
    await list.getByRole("button", { name: /^Legacy/ }).waitFor();
    assert.equal(added[0].name, "Legacy.docx");
    assert.deepEqual(added[0].bytes.slice(0, 2), [80, 75]);
    const transfer = await page.evaluateHandle(() => { const transfer = new DataTransfer(); transfer.items.add(new File(["docx"], "Dropped.docx")); return transfer; });
    await list.dispatchEvent("drop", { dataTransfer: transfer });
    await list.getByRole("button", { name: /^Dropped/ }).waitFor();
    await list.getByRole("button", { name: /^Picked/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill("Renamed");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await list.getByRole("button", { name: /^Renamed/ }).waitFor();
    assert.equal(docs[0].name, "Renamed.docx");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    if (process.env.PROOF_DIR) {
      await mkdir(process.env.PROOF_DIR, { recursive: true });
      await page.screenshot({ path: `${process.env.PROOF_DIR}/word-files-light.png` });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor();
      await page.screenshot({ path: `${process.env.PROOF_DIR}/word-files-dark.png` });
    }
    await list.getByRole("button", { name: /^Renamed/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete document", exact: true }).click();
    await list.getByRole("button", { name: /^Renamed/ }).waitFor({ state: "detached" });
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await createFile("New document");
    await page.locator("[data-word-editor]").waitFor();
    assert.equal(added.at(-1).name, "Untitled document.docx");
    assert.deepEqual(added.at(-1).bytes.slice(0, 2), [80, 75]);
    await page.goto(url);
    await list.getByRole("button", { name: /^Legacy/ }).click();
    await page.getByRole("button", { name: "Choose document destination" }).click();
    await page.getByRole("menuitemradio", { name: /^Open beside note/ }).click();
    await page.locator("[data-pdf-note] [data-word-editor]").waitFor();
    await page.goto(url);
    const presentation = await page.evaluateHandle(bytes => { const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], "Slides.pptx")); return transfer; }, slidesBytes);
    await list.dispatchEvent("drop", { dataTransfer: presentation });
    const slides = list.getByRole("button", { name: /^Slides/ });
    await slides.waitFor();
    assert.match(await slides.textContent(), /SlidesPresentation/);
    await slides.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill("Presentation title");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    const renamedSlides = list.getByRole("button", { name: /^Presentation title/ });
    await renamedSlides.waitFor();
    assert.equal(docs.find(doc => doc.kind === "pptx").name, "Presentation title.pptx");
    await renamedSlides.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open full screen", exact: true }).click();
    await page.getByRole("button", { name: "Slide 1", exact: true }).waitFor({ timeout: 15000 });
    await browser.close();
  } finally { await server.close(); }
});
