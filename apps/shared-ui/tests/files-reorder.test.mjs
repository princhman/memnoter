import assert from "node:assert/strict";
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
      size: 1000, pageCount, available: true,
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
        : command === "file_folders" ? { folders: [], locations: {} }
        : command.startsWith("plugin:") ? 0
        : ["sidebar_items", "due_counts", "unindexed_card_modules", "unindexed_modules"].includes(command) ? []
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
    const lectureNotes = list.getByRole("link", { name: /Lecture notes/ });
    const examReview = list.getByRole("link", { name: /Exam review/ });
    await dragToEdge(lectureNotes, examReview);
    await page.mouse.up();
    await list.locator("[data-file-drop-indicator]").waitFor({ state: "detached" });
    await page.goto(url);
    await list.getByRole("link", { name: /Practice exam/ }).waitFor();
    assert.deepEqual(await list.getByRole("link").allTextContents(), [
      "Lecture notesAlgebra18 pages", "Problem setGeometry6 pages",
      "Exam reviewAlgebra12 pages", "Practice examGeometry9 pages",
    ]);
    assert.deepEqual(moves, []);

    await page.goto(`${url}?module=algebra`);
    const source = list.getByRole("link", { name: /Exam review/ });
    const target = list.getByRole("link", { name: /Lecture notes/ });
    await source.waitFor();
    await pause();
    await dragToEdge(source, target);
    if (process.env.PROOF_DIR) {
      await pause();
      await page.screenshot({ path: `${process.env.PROOF_DIR}/drop-light.png` });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html.dark").waitFor();
      await page.screenshot({ path: `${process.env.PROOF_DIR}/drop-dark.png` });
      await page.emulateMedia({ colorScheme: "light" });
      await page.locator("html:not(.dark)").waitFor();
    }
    await page.mouse.up();
    await list.getByRole("link").first().filter({ hasText: "Exam review" }).waitFor();
    await pause();
    assert.deepEqual(moves, [{ id: "third", targetId: "first", after: false }]);
    assert.equal(new URL(page.url()).pathname.replace(/\/$/, ""), "/files");
    await page.goto(url);
    await list.getByRole("link").first().filter({ hasText: "Exam review" }).waitFor();
    assert.deepEqual(await list.getByRole("link").allTextContents(), [
      "Exam reviewAlgebra12 pages", "Lecture notesAlgebra18 pages",
      "Problem setGeometry6 pages", "Practice examGeometry9 pages",
    ]);
    await pause();
    await page.goto(`${url}?module=algebra`);
    await list.getByRole("link").first().filter({ hasText: "Exam review" }).waitFor();
    assert.equal(await list.getByRole("link").count(), 2);
    await pause();
    await page.close();
  } finally {
    await server.close();
  }
});

test("a nested unfiled PDF can be dragged to root and folder folds follow other windows", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const context = await browser.newContext({ viewport: { width: 1040, height: 660 } });
    const folders = [
      { id: "term", name: "Term", folderId: null },
      { id: "review", name: "Review", folderId: "term" },
      { id: "drafts", name: "Drafts", folderId: null },
    ];
    const locations = { book: "review" };
    const edits = [];
    await context.route("**/files-test-core", async route => {
      const { command, args } = route.request().postDataJSON();
      if (command === "edit_file_folders") {
        const { kind, id, folderId } = args.edit;
        edits.push(args.edit);
        if (kind === "moveDocument") locations[id] = folderId;
        if (kind === "moveFolder") folders.find(folder => folder.id === id).folderId = folderId;
      }
      const result = command === "file_folders" ? { folders, locations }
        : command === "list_documents" ? [{
          id: "book", name: "Course book.pdf", moduleId: "", moduleName: "",
          size: 1000, pageCount: 18, available: true,
        }]
        : command.startsWith("plugin:") ? 0
        : ["modules", "sidebar_items", "due_counts", "unindexed_card_modules", "unindexed_modules"].includes(command) ? []
        : null;
      await route.fulfill({ json: result });
    });
    await context.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        const response = await fetch("/files-test-core", { method: "POST", body: JSON.stringify({ command, args }) });
        return response.json();
      } } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/files`;
    const page = await context.newPage();
    await page.goto(url);
    const list = page.getByRole("list", { name: "Files", exact: true });
    const term = list.getByRole("list", { name: "Term", exact: true });
    const review = term.getByRole("list", { name: "Review", exact: true });
    const dragToRoot = async source => {
      await source.waitFor();
      const from = await source.boundingBox();
      await page.mouse.move(from.x + 80, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 100, from.y, { steps: 8 });
      const root = list.locator("..").getByText("Files", { exact: true });
      await root.waitFor();
      const to = await root.boundingBox();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 18 });
      await root.and(page.locator("[data-file-folder-drop]")).waitFor();
      await page.mouse.up();
    };
    const book = review.getByRole("link", { name: /Course book/ });
    await book.click({ button: "right" });
    const open = page.getByRole("menuitem", { name: "Open", exact: true });
    await open.waitFor();
    assert.equal(await page.getByRole("menuitem", { name: "Open beside note" }).count(), 0);
    await page.keyboard.press("Escape");
    await open.waitFor({ state: "hidden" });
    await dragToRoot(book);
    await list.locator(":scope > li").getByRole("link", { name: /Course book/ }).waitFor();
    await review.getByRole("link", { name: /Course book/ }).waitFor({ state: "detached" });
    await dragToRoot(term.getByRole("button", { name: "Review", exact: true }));
    await term.getByRole("button", { name: "Review", exact: true }).waitFor({ state: "detached" });
    assert.deepEqual(edits, [
      { kind: "moveDocument", id: "book", folderId: null },
      { kind: "moveFolder", id: "review", folderId: null },
    ]);

    const other = await context.newPage();
    await other.goto(url);
    const folderButton = (window, name, expanded) => window.getByRole("button", { name, exact: true, expanded });
    await folderButton(other, "Term", true).waitFor();
    await folderButton(page, "Term", true).click();
    await folderButton(other, "Drafts", true).click();
    await folderButton(other, "Term", false).waitFor();
    await folderButton(page, "Drafts", false).waitFor();
    await page.reload();
    await folderButton(page, "Term", false).waitFor();
    await folderButton(page, "Drafts", false).waitFor();
    await folderButton(other, "Term", false).click();
    await folderButton(page, "Term", true).waitFor();
  } finally {
    await server.close();
  }
});
