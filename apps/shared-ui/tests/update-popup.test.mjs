import assert from "node:assert/strict";
import { test } from "node:test";
import { browserHarness } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);

// The rendered dialog owns dismissal, presentation throttling and priority.
// Transport tests already own detecting fatal/426 refusals; they cannot catch a
// banner, a lost Later action, repeated presentation, or an incorrect download.
test("update dialogs preserve local work, prioritize required updates and throttle optional presentation", async () => {
  const server = await createServer({
    server: { port: 0, strictPort: false },
    define: { "import.meta.env.DEV": "false" },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.updateCalls = [];
      window.installTestBridge({ tauri: { invoke: async (command) => {
        switch (command) {
          case "plugin:updater|check": {
            window.updateCalls.push("check");
            const version = localStorage.getItem("test-available-version") ?? "99.0.0";
            return version ? { rid: 7, currentVersion: "0.1.0", version } : null;
          }
          case "plugin:updater|download_and_install":
            window.updateCalls.push("install");
            if (window.updateCalls.filter(call => call === "install").length === 1) {
              throw new Error("Download interrupted");
            }
            return;
          case "request_restart":
            window.updateCalls.push("restart");
            return;
          case "plugin:opener|open_url":
            window.updateCalls.push("open website");
            return;
        }
      } } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/tests/browser/update-popup.html`;
    await page.goto(url);
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("heading", { name: "Update available", exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.updateCalls), ["check"]);
    if (process.env.PROOF_DIR) await page.waitForTimeout(1500);
    // Required supersedes an optional popup that is already open.
    await page.evaluate(() => window.refuseSync());
    await dialog.getByRole("heading", { name: "Memnoter needs an update to keep syncing", exact: true }).waitFor();
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
      await dialog.getByRole("button", { name: "Download update", exact: true }).waitFor();
      if (process.env.PROOF_DIR) {
        await page.waitForTimeout(2000);
        await page.screenshot({ path: `${process.env.PROOF_DIR}/required-${dark ? "dark" : "light"}.png` });
      }
    }
    await dialog.getByRole("button", { name: "Later", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("textbox", { name: "Local note" }).fill("Still working locally");
    await page.getByRole("button", { name: "Navigate", exact: true }).click();
    await page.evaluate(() => { window.refuseSync(); window.refuseSync(); });
    await page.getByRole("heading", { name: "Files", exact: true }).waitFor();
    assert.equal(await dialog.count(), 0);
    assert.equal(await page.getByRole("textbox", { name: "Local note" }).inputValue(), "Still working locally");

    // A fresh launch can show a required popup even if optional was shown today.
    await page.reload();
    await page.waitForFunction(() => window.refuseSync);
    await page.evaluate(() => window.refuseSync());
    await dialog.getByRole("heading", { name: "Memnoter needs an update to keep syncing", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Download update", exact: true }).click();
    await dialog.getByText("Download interrupted").waitFor();
    await dialog.getByRole("button", { name: "Try again", exact: true }).click();
    await dialog.getByRole("heading", { name: "Update installed", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Restart Memnoter", exact: true }).click();
    await page.waitForFunction(() => window.updateCalls.includes("restart"));
    assert.deepEqual(await page.evaluate(() => window.updateCalls), ["check", "check", "install", "check", "install", "restart"]);
    await dialog.waitFor({ state: "hidden" });

    // Another release on the same day is available without opening the popup.
    await page.evaluate(() => localStorage.setItem("test-available-version", "99.0.1"));
    await page.reload();
    await page.getByRole("button", { name: "Download update to v99.0.1", exact: true }).waitFor();
    assert.equal(await dialog.count(), 0);

    await page.evaluate(() => {
      localStorage.setItem("memnoter-release-popup-shown", String(Date.now() - 86_400_001));
      localStorage.setItem("test-available-version", "");
    });
    await page.reload();
    await page.getByRole("button", { name: "Check for updates", exact: true }).waitFor();
    assert.equal(await dialog.count(), 0);

    // Once the presentation window expires, a new installer may show.
    await page.evaluate(() => localStorage.setItem("test-available-version", "99.0.2"));
    await page.reload();
    await dialog.getByRole("heading", { name: "Update available", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Later", exact: true }).click();
    await page.getByRole("textbox", { name: "Local note" }).fill("Available after optional Later too");

    await page.evaluate(() => {
      localStorage.removeItem("memnoter-release-popup-shown");
      localStorage.setItem("test-available-version", "99.0.3");
    });
    await page.reload();
    await dialog.getByRole("heading", { name: "Update available", exact: true }).waitFor();
    await page.clock.install();
    await page.evaluate(() => localStorage.setItem("test-available-version", ""));
    await dialog.getByRole("button", { name: "Download update" }).click();
    await dialog.getByRole("heading", { name: "No update available" }).waitFor();
    await page.clock.fastForward(11_000);
    await dialog.getByRole("button", { name: "Check again", exact: true }).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Download update" }).count(), 0);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    assert.notEqual(await page.evaluate(() => localStorage.getItem("memnoter-dismissed-release")), "v99.0.3");
    await context.close();
  } finally { await browser?.close(); await server.close(); }
});
