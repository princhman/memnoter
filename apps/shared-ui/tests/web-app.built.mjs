import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import JSZip from "jszip";
import { chromium } from "playwright";
import { preview } from "vite";
import * as Y from "yjs";
import { deriveKey, encryptBlob, makeKeyCheck, newSalt } from "../src/lib/sync/crypto.ts";
import { makeBlobRef, SYNC_CONTRACT, toBase64 } from "../src/lib/sync/protocol.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const pdf = fileURLToPath(new URL("./fixtures/latex/main.pdf", import.meta.url));
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function withBuiltApp(run, options) {
  const server = await preview({ root, mode: "web", preview: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    browser = await chromium.launch(options);
    await run(browser, `http://127.0.0.1:${server.httpServer.address().port}/`);
  } finally {
    await browser?.close();
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  }
}

async function openBuiltApp(page, url) {
  page.setDefaultTimeout(10_000);
  const wasm = page.waitForResponse(/\/assets\/memnoter_wasm_bg-[^/]+\.wasm$/);
  await page.goto(url);
  assert.ok((await wasm).ok(), "the app loaded the real WASM core");
}

// On the settings page its breadcrumb is a link named Settings too.
const settingsLink = page => page.getByRole("link", { name: "Settings", exact: true }).and(page.locator("a"));

// The welcome page offers this while there are no modules.
const newModule = page => page.getByRole("button", { name: /^New module/ });

async function createModule(page, title) {
  await newModule(page).click();
  const input = page.getByRole("textbox", { name: "Name", exact: true });
  assert.equal(await input.evaluate(element => element.spellcheck), true);
  await input.fill(title);
  await button(page, "Create").click();
}

async function selectSection(page, section) {
  await button(page, "Select module section").click();
  await page.getByRole("menuitemradio", { name: section, exact: true }).click();
}

async function addPdf(page) {
  await selectSection(page, "Files");
  await addFiles(page, pdf);
  await button(page, "main PDF").waitFor();
}

async function addFiles(page, files) {
  await button(page, "Create or add files").click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("menuitem", { name: "Add files…", exact: true }).click(),
  ]);
  await chooser.setFiles(files);
}

async function pickBackup(page, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"), button(page, "Restore from file…").click(),
  ]);
  await chooser.setFiles(file);
  return page.getByRole("dialog", { name: "Restore backup?" });
}

const proofDir = process.env.PROOF_DIR;
async function capture(page, name) {
  if (!proofDir) return;
  await mkdir(proofDir, { recursive: true });
  await page.screenshot({ path: join(proofDir, `${name}.png`), animations: "disabled" });
}

// Run with node --test tests/web-app.built.mjs after building the WASM core and web app.
test("the built web app can edit its first note and open app routes offline", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await newModule(page).waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.context().setOffline(true);
    await createModule(page, "Offline note");
    const editor = page.locator('.tiptap[contenteditable="true"]');
    await editor.fill("Written offline");
    await editor.getByText("Written offline", { exact: true }).waitFor();
    await page.goto(new URL("#/review", url).href);
    await page.getByRole("heading", { name: "No cards yet", exact: true }).waitFor();
    await page.goto(new URL("#/files", url).href);
    await page.locator("[data-files-view]").waitFor();
    await page.goto(new URL("#/settings", url).href);
    await button(page, "Sync & backups").waitFor();
  }));

test("editor settings change notes in the built web app and survive a reload", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "Editor settings");
    await page.locator('.tiptap[contenteditable="true"]').click();
    await page.keyboard.type("Plants make {{glucose}} in the leaves");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Plain line");
    const plain = page.locator(".tiptap > p", { hasText: "Plain line" });
    const look = async () => {
      // With the caret on the plain line, the cloze's own line is idle.
      await plain.click();
      return page.evaluate(async () => {
        await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
        const paragraph = [...document.querySelectorAll(".tiptap > p")].find(p => p.textContent === "Plain line");
        return {
          highlighted: getComputedStyle(document.querySelector(".tiptap .cloze-text")).backgroundColor !== "rgba(0, 0, 0, 0)",
          margin: parseFloat(getComputedStyle(paragraph).marginTop),
        };
      });
    };
    const before = await look();
    assert.equal(before.highlighted, true, "highlights show by default");

    await settingsLink(page).click();
    await button(page, "Editor").click();
    await page.getByRole("switch", { name: "Hide cloze highlights", exact: true }).click();
    await page.getByRole("combobox", { name: "Space between paragraphs", exact: true }).selectOption("spacious");
    await page.goBack();
    const after = await look();
    assert.equal(after.highlighted, false);
    assert.ok(Math.abs(after.margin - before.margin * 2) < 0.1, `spacing doubled: ${before.margin} to ${after.margin}`);
    await page.reload();
    assert.deepEqual(await look(), after, "survives a reload");
  }));

test("Shift+right-click leaves spelling corrections to the browser", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "Browser spelling");
    const editor = page.locator('.tiptap[contenteditable="true"]');
    await editor.fill("retrieeval");
    await page.evaluate(() => {
      window.spellingEvents = {};
      for (const type of ["mousedown", "contextmenu"]) {
        document.addEventListener(type, event => { window.spellingEvents[type] = event.defaultPrevented; }, { once: true });
      }
    });
    const word = editor.getByText("retrieeval", { exact: true });
    await word.click({ button: "right", modifiers: ["Shift"] });
    assert.deepEqual(await page.evaluate(() => window.spellingEvents), { mousedown: false, contextmenu: false });
    const menu = page.getByRole("combobox", { name: "Filter insert commands" });
    assert.equal(await menu.count(), 0);
    await word.click({ button: "right" });
    await menu.waitFor();
  }));

test("the built web app can open an imported PDF from browser storage", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "PDF test");
    await addPdf(page);
    await button(page, "main PDF").click();
    await page.locator(".pdf-viewport canvas").first().waitFor();
  }));

for (const [kind, file, label, ready] of [
  ["PDF", pdf, "main PDF", ".pdf-viewport canvas"],
  ["Word", fileURLToPath(new URL("../src/assets/blank.docx", import.meta.url)), "blank Document", ".word-editor .layout-page"],
  ["PowerPoint", fileURLToPath(new URL("./fixtures/presentation/sample.pptx", import.meta.url)), "sample Presentation", ".presentation-canvas .pptx-surface__slide"],
  ["LaTeX", fileURLToPath(new URL("./fixtures/latex/main.tex", import.meta.url)), "main LaTeX", ".cm-content"],
]) {
  test(`the built web app can open a stored ${kind} file for the first time offline`, { timeout: 60_000 }, () =>
    withBuiltApp(async (browser, url) => {
      const page = await browser.newPage();
      await openBuiltApp(page, url);
      await createModule(page, `Offline ${kind}`);
      await selectSection(page, "Files");
      await addFiles(page, file);
      const document = button(page, label);
      await document.waitFor();
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      await page.context().setOffline(true);
      await page.reload();
      await document.click();
      await page.locator(ready).first().waitFor();
    }));
}

test("the built web app can create its first PowerPoint presentation offline", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "Offline presentation");
    await selectSection(page, "Files");
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.context().setOffline(true);
    await page.reload();
    await button(page, "Create or add files").click();
    await page.getByRole("menuitem", { name: "New presentation", exact: true }).click();
    await page.waitForURL(/#\/files\/[0-9a-f-]+$/);
    await page.locator(".presentation-canvas .pptx-surface__slide").waitFor();
  }));

test("the built web app can open the drawing editor for the first time offline", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "Offline drawing");
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.context().setOffline(true);
    await page.locator(".tiptap[contenteditable='true']").click();
    await page.keyboard.type("/drawing");
    const option = page.getByRole("option", { name: /^Drawing/ });
    await option.click();
    await page.getByLabel("Drawing paper").waitFor();
  }));

test("a web PDF opens before the file service worker controls the page", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await page.addInitScript(() => Object.defineProperty(navigator, "serviceWorker", { value: undefined }));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await openBuiltApp(page, url);
    await createModule(page, "PDF without file service");
    await addPdf(page);
    await button(page, "main PDF").click();
    await page.locator(".pdf-viewport canvas").first().waitFor();
    await button(page, "Close preview").click();
    await page.getByRole("button", { name: /^main (PDF|\d+ pages)$/ }).click();
    await page.locator(".pdf-viewport canvas").first().waitFor();
    assert.deepEqual(errors, []);
  }));

test("the built web app can reload and reopen an already viewed PDF offline", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "Offline PDF");
    await addPdf(page);
    await button(page, "main PDF").click();
    const canvas = page.locator(".pdf-viewport canvas").first();
    await canvas.waitFor();
    await button(page, "Open full screen").click();
    await page.waitForURL(/#\/files\/[0-9a-f-]+$/);
    await canvas.waitFor();
    await page.context().setOffline(true);
    await page.reload();
    await canvas.waitFor();
    await page.goto(new URL("#/files", url).href);
    await page.getByRole("button", { name: /^main (PDF|\d+ pages)$/ }).click();
    await canvas.waitFor();
  }));

function largePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
  ];
  const padding = Buffer.alloc(40 * 1024 * 1024);
  const parts = [Buffer.from("%PDF-1.4\n")];
  const offsets = [];
  let length = parts[0].length;
  for (const [index, object] of objects.entries()) {
    const part = Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`);
    offsets.push(length);
    parts.push(part);
    length += part.length;
  }
  const stream = Buffer.from(`4 0 obj\n<< /Length ${padding.length} >>\nstream\n`);
  const end = Buffer.from("\nendstream\nendobj\n");
  offsets.push(length);
  parts.push(stream, padding, end);
  length += stream.length + padding.length + end.length;
  const xref = offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  parts.push(Buffer.from(`xref\n0 5\n0000000000 65535 f \n${xref}trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

async function signInToLocalWorker(page, syncOrigin, email, create) {
  // Even a misconfigured build must keep these sign-in requests local.
  await page.route(/\/v1\/auth\/start$/, route => new URL(route.request().url()).origin === syncOrigin ? route.continue() : route.abort());
  await settingsLink(page).click();
  await button(page, "Sync & backups").click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await button(page, "Send code").click();
  const result = await page.getByText(/Development code: \d{6}/).textContent();
  await page.getByLabel(/Code sent to/).fill(result.match(/\d{6}/)[0]);
  await button(page, "Continue").click();
  await page.getByLabel(create ? "Create a sync passphrase" : "Sync passphrase", { exact: true }).fill("a local testing passphrase");
  if (create) await page.getByLabel("Repeat passphrase").fill("a local testing passphrase");
  await button(page, "Turn on sync").click();
  await page.getByText(/Signed in as /).waitFor();
}

// Build with VITE_SYNC_SERVER pointing to the same local Wrangler worker.
const syncServer = process.env.MEMNOTER_TEST_SYNC_SERVER;
test("a fresh browser waits for synced documents and drawings within a 256 MiB JS heap", {
  timeout: 120_000,
  skip: !syncServer && "Set MEMNOTER_TEST_SYNC_SERVER to the local development sync Worker",
}, () => withBuiltApp(async (browser, url) => {
  const endpoint = new URL(syncServer);
  assert.ok(["127.0.0.1", "localhost"].includes(endpoint.hostname));
  const email = `browser-files-${Date.now()}@example.test`;
  const first = await browser.newPage();
  await openBuiltApp(first, url);
  await createModule(first, "Synced files");
  const editor = first.locator(".tiptap[contenteditable='true']").first();
  await editor.click();
  const noteUrl = first.url();
  await first.keyboard.type("/drawing");
  await first.getByRole("option", { name: /^Drawing/ }).waitFor();
  await first.keyboard.press("Enter");
  const paper = first.getByLabel("Drawing paper");
  await paper.waitFor();
  const box = await paper.boundingBox();
  await first.mouse.move(box.x + 70, box.y + 80);
  await first.mouse.down();
  await first.mouse.move(box.x + 180, box.y + 130, { steps: 12 });
  await first.mouse.up();
  await button(first, "Done").click();
  await editor.getByRole("img", { name: "Drawing" }).waitFor();
  const drawingSource = await editor.evaluate(element => {
    let source;
    element.editor.state.doc.descendants(node => { if (node.attrs.drawing?.sourceId) source = node.attrs.drawing.sourceId; });
    return source;
  });
  assert.ok(drawingSource);
  await selectSection(first, "Files");
  const temp = await mkdtemp(join(tmpdir(), "memnoter-web-sync-files-"));
  const release = Promise.withResolvers();
  try {
    const big = join(temp, "Large.pdf");
    const latex = join(temp, "Article.tex");
    await writeFile(big, largePdf());
    await writeFile(latex, "\\documentclass{article}\n\\begin{document}\nSynced source\n\\end{document}");
    const fixtures = [
      fileURLToPath(new URL("../src/assets/blank.docx", import.meta.url)),
      fileURLToPath(new URL("./fixtures/presentation/sample.pptx", import.meta.url)),
      latex,
      big,
    ];
    await addFiles(first, fixtures);
    await button(first, "Large PDF").waitFor();
    const uploaded = new Set();
    const filesUploaded = first.waitForResponse(response => {
      if (response.ok() && response.url().startsWith(endpoint.origin + "/v1/files/") && response.request().method() === "PUT") uploaded.add(response.url());
      return uploaded.size === fixtures.length + 2;
    }, { timeout: 45_000 });
    await signInToLocalWorker(first, endpoint.origin, email, true);
    await filesUploaded;

    const second = await browser.newPage({ colorScheme: "light", viewport: { width: 1200, height: 800 } });
    await openBuiltApp(second, url);
    let holdSource = true;
    await second.route(requestUrl => requestUrl.origin === endpoint.origin && requestUrl.pathname.startsWith("/v1/files/"), async route => {
      if (route.request().method() === "GET") {
        await release.promise;
        if (holdSource && route.request().url().endsWith("/" + drawingSource)) {
          await route.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" } });
          return;
        }
      }
      await route.continue();
    });
    const errors = [];
    second.on("pageerror", error => errors.push(error.message));
    await signInToLocalWorker(second, endpoint.origin, email, false);
    await second.goto(noteUrl);
    const drawing = second.locator(".tiptap .note-image-block[data-drawing]");
    await drawing.getByText("Downloading from your other devices", { exact: true }).waitFor();
    await second.goto(new URL("#/files", url).href);
    for (const [name, message] of [
      ["blank", "Waiting for this document to download…"],
      ["sample", "Waiting for this presentation to download…"],
      ["Article", "Downloading from your other devices"],
      ["Large", "Downloading from your other devices"],
    ]) {
      await button(second, `${name} Downloading`).click();
      await second.getByText(message, { exact: true }).waitFor();
    }
    const filesUrl = second.url();
    await settingsLink(second).click();
    const exportBackup = button(second, "Export backup");
    const confirmation = second.getByRole("dialog", { name: "Export partial backup?" });
    const downloads = [];
    second.on("download", download => downloads.push(download));
    await exportBackup.click();
    await confirmation.getByText(`${fixtures.length + 2} files have yet to download. Exporting now will leave them out of the backup.`).waitFor();
    for (const scheme of ["light", "dark"]) {
      await second.emulateMedia({ colorScheme: scheme });
      await second.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, scheme === "dark");
      await capture(second, `partial-backup-${scheme}`);
    }
    await button(confirmation, "Cancel").click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(downloads.length, 0);
    await exportBackup.click();
    const [backup] = await Promise.all([
      second.waitForEvent("download"),
      button(confirmation, "Export anyway").click(),
    ]);
    assert.match(backup.suggestedFilename(), /^Memnoter Backup .*\.zip$/);
    await second.goto(filesUrl);
    await button(second, "Large Downloading").click();

    release.resolve();
    const canvas = second.locator(".pdf-viewport canvas").first();
    await canvas.waitFor({ timeout: 30_000 });
    await button(second, "Large 1 page").waitFor();
    await second.reload();
    await canvas.waitFor();

    await second.goto(noteUrl);
    await drawing.getByRole("img", { name: "Drawing" }).click();
    await button(second, "Image actions").click();
    await second.getByRole("menuitem", { name: "Edit drawing", exact: true }).click();
    await second.getByRole("dialog", { name: "Opening drawing" }).getByText("Downloading from your other devices").waitFor();
    holdSource = false;
    await second.getByLabel("Drawing paper").waitFor({ timeout: 35_000 });
    await button(second, "Close").click();
    assert.deepEqual(errors, []);
  } finally {
    release.resolve();
    await rm(temp, { recursive: true, force: true });
  }
}, { args: ["--js-flags=--max-old-space-size=256"] }));

test("a downloaded backup restores notes and attached files into a fresh browser profile", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const title = "Memory journal";
    const text = "Today I practised retrieeval.";
    const page = await browser.newPage({ colorScheme: "light", viewport: { width: 1200, height: 800 } });
    await openBuiltApp(page, url);
    await createModule(page, title);
    const editor = page.locator('.tiptap[contenteditable="true"]');
    await editor.fill(text);
    assert.equal(await editor.getAttribute("spellcheck"), "true");
    await capture(page, "native-spellcheck");
    await addPdf(page);

    await settingsLink(page).click();
    const exportButton = button(page, "Export backup");
    await exportButton.waitFor();
    assert.equal(await page.getByText("Automatic backup", { exact: true }).count(), 0);
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, scheme === "dark");
      await capture(page, `backup-${scheme}`);
    }
    const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
    assert.match(download.suggestedFilename(), /^Memnoter Backup .*\.zip$/);
    const downloadDir = await mkdtemp(join(tmpdir(), "memnoter-backup-"));
    const archive = join(downloadDir, download.suggestedFilename());

    try {
      await download.saveAs(archive);
      assert.ok((await stat(archive)).size > 0);
      if (proofDir) await download.saveAs(join(proofDir, "sample-backup.zip"));
      // Browser.newPage gives the restore its own storage, cookies and OPFS.
      const target = await browser.newPage({ colorScheme: "light" });
      await openBuiltApp(target, url);
      await newModule(target).waitFor();
      assert.equal(await target.getByText(title, { exact: true }).count(), 0);
      await settingsLink(target).click();
      const dialog = await pickBackup(target, archive);
      await dialog.waitFor();
      await capture(target, "restore-confirmation");
      await button(target, "Restore").click();
      await target.getByRole("button", { name: /^Restore backup from/ }).waitFor(); // The pre-restore snapshot survived the reload.
      await target.getByRole("link", { name: title, exact: true }).click();
      await target.locator(".tiptap").getByText(text, { exact: true }).waitFor();
      await capture(target, "restored-note");
      await selectSection(target, "Files");
      await button(target, "main PDF").click();
      await target.locator(".pdf-viewport canvas").first().waitFor();
      await capture(target, "restored-pdf");

      await settingsLink(target).click();
      const invalid = await pickBackup(target, {
        name: "broken.zip", mimeType: "application/zip", buffer: Buffer.from("truncated backup"),
      });
      await button(target, "Restore").click();
      await invalid.getByRole("alert").filter({ hasText: "Invalid backup file" }).waitFor();
      await button(target, "Cancel").click();
      await target.getByRole("link", { name: title, exact: true }).click();
      await selectSection(target, "Notes");
      await target.locator(".tiptap").getByText(text, { exact: true }).waitFor();
    } finally {
      await rm(downloadDir, { recursive: true, force: true });
    }
  }));

async function ankiPackage(dir, image) {
  const path = join(dir, "collection.anki2");
  const db = new DatabaseSync(path);
  db.exec(`create table col (decks text, models text, crt integer default 1000);
    create table notes (id integer primary key, mid integer, flds text, tags text, guid text);
    create table cards (id integer primary key, nid integer, did integer, ord integer, odid integer default 0, odue integer default 0, type integer default 0, queue integer default 0, due integer default 0, ivl integer default 0, factor integer default 2500, reps integer default 0, lapses integer default 0, flags integer default 0);
    create table revlog (id integer, cid integer, usn integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer);`);
  db.prepare("insert into col (decks, models) values (?, ?)").run(
    JSON.stringify({ 10: { id: 10, name: "Logos", dyn: 0 } }),
    JSON.stringify({ 100: { id: 100, name: "Basic", type: 0, flds: [{ name: "Front", ord: 0 }, { name: "Back", ord: 1 }], tmpls: [{}] } }),
  );
  db.prepare("insert into notes values (1, 100, ?, '', 'guid-1')").run('Whose logo is this? <img src="logo.png">\x1fMemnoter');
  db.exec("insert into cards (id, nid, did, ord) values (1001, 1, 10, 0)");
  db.close();
  return new JSZip().file("collection.anki2", await readFile(path)).file("media", '{"0":"logo.png"}').file("0", image)
    .generateAsync({ type: "nodebuffer" });
}

test("an Anki deck with an image imports, counts the local study day and exports again", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    // Midnight in Kolkata is never midnight in UTC, whatever the date.
    const context = await browser.newContext({ timezoneId: "Asia/Kolkata", viewport: { width: 1200, height: 800 } });
    await context.addInitScript(() => {
      window.studyDays = [];
      const asked = new Set();
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message?.command === "study_day") {
          if (!asked.size) this.addEventListener("message", ({ data }) => { if (asked.has(data.id)) window.studyDays.push(data.value); });
          asked.add(message.id);
        }
        return post.call(this, message, ...rest);
      };
    });
    const page = await context.newPage();
    await openBuiltApp(page, url);
    const image = await readFile(new URL("../../../brand/icon-purple-256.png", import.meta.url));
    const dir = await mkdtemp(join(tmpdir(), "memnoter-web-anki-"));
    try {
      await page.getByRole("button", { name: /^Import cards/ }).click();
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"), page.getByRole("button", { name: /^Anki package/ }).click(),
      ]);
      await chooser.setFiles({ name: "Logos.apkg", mimeType: "application/zip", buffer: await ankiPackage(dir, image) });
      await button(page, "Next").click();
      await button(page, "Next").click();
      await page.getByText("1 module, 1 card and 1 attachment", { exact: true }).waitFor();
      await capture(page, "anki-review");
      await button(page, "Import 1 card").click();
      await page.getByText("Imported 1 module and 1 card.", { exact: true }).waitFor();
      await button(page, "Open imported cards").click();
      await page.getByRole("link", { name: "Logos", exact: true }).click();
      const picture = page.locator(".tiptap img").first();
      await picture.waitFor();
      await page.waitForFunction(() => document.querySelector(".tiptap img")?.naturalWidth === 256);
      await capture(page, "anki-imported-note");

      await page.goto(new URL("#/review", url).href);
      await page.waitForFunction(() => window.studyDays.length > 0);
      const { day, midnight } = await page.evaluate(() => ({ day: window.studyDays[0], midnight: new Date().setHours(0, 0, 0, 0) }));
      assert.equal((typeof day === "string" ? JSON.parse(day) : day).start, midnight);

      await page.keyboard.press("Control+k");
      await page.getByRole("combobox", { name: "Search modules and commands" }).fill("export cards");
      await page.getByRole("option", { name: /^Export cards/ }).click();
      await page.getByRole("dialog", { name: "Export cards" }).waitFor();
      await capture(page, "card-export");
      const [download] = await Promise.all([page.waitForEvent("download"), button(page, "Export").click()]);
      assert.match(download.suggestedFilename(), /\.apkg$/);
      const saved = join(dir, "export.apkg");
      await download.saveAs(saved);
      const zip = await JSZip.loadAsync(await readFile(saved));
      const exported = await zip.file("0").async("nodebuffer");
      const zstd = exported.readUInt32LE(0) === 0xfd2fb528;
      assert.deepEqual(zstd ? zstdDecompressSync(exported) : exported, image);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }));

test("a second tab can retry after the first releases browser storage", { timeout: 30_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const context = await browser.newContext({ colorScheme: "light", viewport: { width: 1200, height: 800 } });
    const first = await context.newPage();
    await openBuiltApp(first, url);
    await newModule(first).waitFor();
    const second = await context.newPage();
    second.setDefaultTimeout(10_000);
    await second.goto(url);
    const message = second.getByRole("heading", { name: "Memnoter is already open in another tab" });
    await message.waitFor();
    await capture(second, "tab-in-use-light");
    await second.emulateMedia({ colorScheme: "dark" });
    await second.waitForFunction(() => document.documentElement.classList.contains("dark"));
    await capture(second, "tab-in-use-dark");
    await button(second, "Try again").click();
    await message.waitFor();
    await createModule(first, "First tab note");
    await first.locator('.tiptap[contenteditable="true"]').waitFor();
    await first.close();
    await button(second, "Try again").click();
    await second.getByRole("link", { name: "First tab note", exact: true })
      .and(second.locator('[data-sidebar="menu-button"]')).waitFor();
  }));

test("first web sync shows downloads before publishing the vault", { timeout: 30_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    const email = "sync-proof@example.test";
    const passphrase = "local sync passphrase";
    const salt = newSalt();
    const key = await deriveKey(passphrase, salt);
    const keyInfo = { salt, check: await makeKeyCheck(key) };
    const moduleId = crypto.randomUUID();
    const fileId = crypto.randomUUID();
    const title = "Field notes";
    const text = "This note came from another device.";
    const blobId = "8".repeat(32);
    const vault = new Y.Doc();
    vault.getMap("modules").set(`${moduleId}.name`, title);
    vault.getMap("files").set(fileId, JSON.stringify({ module: moduleId, type: "image/png" }));
    const vaultBytes = await encryptBlob(key, "vault", Y.encodeStateAsUpdate(vault));
    vault.destroy();

    const note = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    const content = new Y.XmlText();
    content.insert(0, text);
    paragraph.insert(0, [content]);
    const card = new Y.XmlElement("paragraph");
    card.setAttribute("cardId", crypto.randomUUID());
    const prompt = new Y.XmlText();
    prompt.insert(0, "What did sync bring? :: A flashcard.");
    card.insert(0, [prompt]);
    const image = new Y.XmlElement("image");
    image.setAttribute("fileId", fileId);
    note.getXmlFragment("default").push([paragraph, card, image]);
    const noteBytes = await encryptBlob(key, moduleId, Y.encodeStateAsUpdate(note));
    note.destroy();
    const png = await readFile(new URL("../../../brand/icon-purple-256.png", import.meta.url));
    const fileBytes = await encryptBlob(key, SYNC_CONTRACT.fileAadPrefix + fileId, png);

    const blobRequested = Promise.withResolvers();
    const releaseBlob = Promise.withResolvers();
    const releaseFile = Promise.withResolvers();
    await page.route("**/v1/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      const headers = { "Access-Control-Allow-Origin": "*" };
      if (pathname.endsWith("/auth/start")) return route.fulfill({ json: { ok: true, devCode: "123456" }, headers });
      if (pathname.endsWith("/auth/verify")) return route.fulfill({ json: { email, userId: "test", token: "test" }, headers });
      if (pathname.endsWith("/key")) return route.fulfill({ json: { key: keyInfo }, headers });
      if (pathname.endsWith(`/blobs/${blobId}`)) {
        blobRequested.resolve();
        await releaseBlob.promise;
        return route.fulfill({ body: Buffer.from(noteBytes), headers });
      }
      if (pathname.endsWith(`/files/${fileId}`)) {
        await releaseFile.promise;
        return route.fulfill({ body: Buffer.from(fileBytes), headers });
      }
      return route.fulfill({ status: 404, headers });
    });
    await page.routeWebSocket("**/v1/sync", socket => {
      socket.onMessage(message => {
        const frame = JSON.parse(message);
        const send = value => socket.send(JSON.stringify(value));
        if (frame.t === "hello") {
          if (frame.cursor < 1) send({ t: "entries", entries: [{ seq: 1, doc: "vault", data: toBase64(vaultBytes) }] });
          if (frame.cursor < 2) send({ t: "entries", entries: [{ seq: 2, doc: moduleId, data: toBase64(makeBlobRef(blobId)) }] });
          send({ t: "ready", head: 2 });
        }
        if (frame.t === "push") send({ t: "ack", id: frame.id, seq: 2 });
      });
    });

    await openBuiltApp(page, url);
    await settingsLink(page).click();
    await button(page, "Sync & backups").click();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await button(page, "Send code").click();
    await page.getByLabel(/Code sent to/).fill("123456");
    await button(page, "Continue").click();
    await page.getByLabel("Sync passphrase", { exact: true }).fill(passphrase);
    await button(page, "Turn on sync").click();
    try {
      const sidebarStatus = page.locator('[data-sidebar="content"]').getByRole("status")
        .filter({ hasText: "Downloading your notes" });
      await sidebarStatus.waitFor();
      await blobRequested.promise;
      const reviewCounts = page.locator('[data-sidebar="menu-button"] [aria-label$=" new"]');
      assert.equal(await reviewCounts.count(), 0);
      await button(page, "Files").click();
      await page.waitForURL(/#\/files$/);
      await sidebarStatus.waitFor();
      await page.goto(new URL("#/", url).href);
      await sidebarStatus.waitFor();
      assert.equal(await page.getByRole("link", { name: title, exact: true }).count(), 0);
      await settingsLink(page).click();
      await button(page, "Sync & backups").click();
      releaseBlob.resolve();
      await page.getByRole("status").filter({ hasText: "Downloading your files" }).waitFor();
      await page.getByRole("link", { name: title, exact: true }).waitFor();
      await sidebarStatus.waitFor({ state: "hidden" });
      releaseFile.resolve();
      await page.getByRole("status").filter({ hasText: "Up to date" }).waitFor();
      await page.getByRole("link", { name: title, exact: true }).click();
      await page.locator(".tiptap").getByText(text, { exact: true }).waitFor();
      const downloaded = await page.evaluate(async id => {
        const response = await fetch(`__memnoter_files/files/${id}`);
        if (!response.ok) throw new Error(`Could not read synced image (HTTP ${response.status})`);
        return Array.from(new Uint8Array(await response.arrayBuffer()));
      }, fileId);
      assert.deepEqual(Buffer.from(downloaded), png);
      await reviewCounts.filter({ hasText: "1" }).waitFor();
      await settingsLink(page).click();
      await button(page, "Sync & backups").click();
      await page.context().setOffline(true);
      await page.getByRole("status").filter({ hasText: "Offline. Changes are kept" }).waitFor();
      await page.context().setOffline(false);
      await page.getByRole("status").filter({ hasText: "Up to date" }).waitFor();
    } finally {
      releaseBlob.resolve();
      releaseFile.resolve();
    }
  }));
