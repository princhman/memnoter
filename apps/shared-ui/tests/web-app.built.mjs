import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const pdf = fileURLToPath(new URL("./fixtures/latex/main.pdf", import.meta.url));
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function withBuiltApp(run) {
  const server = await preview({ root, mode: "web", preview: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    browser = await chromium.launch();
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

async function createModule(page, title) {
  await button(page, "New module").click();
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
  await button(page, "Create or add files").click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("menuitem", { name: "Add files…", exact: true }).click(),
  ]);
  await chooser.setFiles(pdf);
  await button(page, "main PDF").waitFor();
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
test("the built web app can open an imported PDF from browser storage", { timeout: 60_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const page = await browser.newPage();
    await openBuiltApp(page, url);
    await createModule(page, "PDF test");
    await addPdf(page);
    await button(page, "main PDF").click();
    await page.locator(".pdf-viewport canvas").first().waitFor();
  }));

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

    await page.getByRole("link", { name: "Settings", exact: true }).click();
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
      await button(target, "New module").waitFor();
      assert.equal(await target.getByText(title, { exact: true }).count(), 0);
      await target.getByRole("link", { name: "Settings", exact: true }).click();
      const dialog = await pickBackup(target, archive);
      await dialog.waitFor();
      await capture(target, "restore-confirmation");
      await button(target, "Restore").click();
      await button(target, "Restore…").waitFor(); // The pre-restore snapshot survived the reload.
      await target.getByRole("link", { name: title, exact: true }).click();
      await target.locator(".tiptap").getByText(text, { exact: true }).waitFor();
      await capture(target, "restored-note");
      await selectSection(target, "Files");
      await button(target, "main PDF").click();
      await target.locator(".pdf-viewport canvas").first().waitFor();
      await capture(target, "restored-pdf");

      await target.getByRole("link", { name: "Settings", exact: true }).click();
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

test("a second tab can retry after the first releases browser storage", { timeout: 30_000 }, () =>
  withBuiltApp(async (browser, url) => {
    const context = await browser.newContext({ colorScheme: "light", viewport: { width: 1200, height: 800 } });
    const first = await context.newPage();
    await openBuiltApp(first, url);
    await button(first, "New module").waitFor();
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
