import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

// Run with node --test tests/web-app.built.mjs after building the WASM core and web app.
test("the built web app can open an imported PDF from browser storage", { timeout: 60_000 }, async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await preview({ root, mode: "web", preview: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    const button = name => page.getByRole("button", { name, exact: true });
    const wasm = page.waitForResponse(/\/assets\/memnoter_wasm_bg-[^/]+\.wasm$/);
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    assert.ok((await wasm).ok(), "the app loaded the real WASM core");

    await button("New module").click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("PDF test");
    await button("Create").click();
    await button("Select module section").click();
    await page.getByRole("menuitemradio", { name: "Files", exact: true }).click();
    await button("Create or add files").click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "Add files…", exact: true }).click(),
    ]);
    await chooser.setFiles(fileURLToPath(new URL("./fixtures/latex/main.pdf", import.meta.url)));
    await button("main PDF").click();
    await page.locator(".pdf-viewport canvas").first().waitFor();
  } finally {
    await browser?.close();
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  }
});
