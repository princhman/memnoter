import assert from "node:assert/strict";
import { test } from "node:test";
import { browserHarness } from "./support/browser.mjs";
const { createServer, webkit } = browserHarness(import.meta.url);

test("palette drills into a closed module and opens a heading with its caret", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      localStorage.setItem("app-state", JSON.stringify({ sidebarSections: true }));
      window.saved = [];
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra", heading_numbering: true }, { id: "m2", name: "Empty module", heading_numbering: false }];
        if (command === "search_notes") {
          if (window.failSearch) throw new Error("Search unavailable");
          if (args.query === "pending") return new Promise(resolve => { window.finishSearch = resolve; });
          return [{ module_id: "m1", name: "Algebra", name_marked: "Algebra", snippet: "" }];
        }
        if (command === "get_content") return { state: args.moduleId === "m1" ? window.saved : [], updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        return [];
      } } });
    });
    const origin = `http://localhost:${server.httpServer.address().port}`;
    await page.goto(`${origin}/m2`);
    await page.locator(".tiptap[contenteditable=true]").waitFor();
    await page.evaluate(async () => {
      const { paletteContent } = await import("/tests/browser/palette-content.js");
      window.saved = await paletteContent();
    });
    const input = page.getByRole("combobox", { name: /^(Search modules and commands|Find a section)$/ });
    const options = page.getByRole("option");
    const checkNumbers = async expected => {
      assert.equal(await options.count(), expected.length);
      for (const number of expected) assert.equal(await options.getByText(number, { exact: true }).count(), 1);
      assert.equal(await options.getByText(/^H[1-6]?$/).count(), 0, "chapter numbers replace generic heading badges");
    };
    await page.keyboard.press("Meta+k");
    await options.filter({ hasText: "Algebra" }).hover();
    await input.press("Control+Enter");
    await options.filter({ hasText: "Foundations" }).waitFor({ timeout: 5000 });
    assert.equal(await options.count(), 2);
    assert.equal(await options.getByText("Foundations", { exact: true }).count(), 1);
    assert.equal(await options.getByText("Geometry", { exact: true }).count(), 1);
    await checkNumbers(["1", "2"]);
    assert.ok(page.url().endsWith("/m2"));
    await input.press("ArrowRight");
    await options.filter({ hasText: "Numbers" }).waitFor();
    assert.equal(await options.count(), 2);
    assert.equal(await options.getByText("Numbers", { exact: true }).count(), 1);
    assert.equal(await options.getByText("Equations", { exact: true }).count(), 1);
    await checkNumbers(["1.1", "1.2"]);
    await input.press("Meta+Enter");
    await options.filter({ hasText: "Integers" }).waitFor();
    await checkNumbers(["1.1.1"]);
    await input.press("Backspace");
    await options.filter({ hasText: "Numbers" }).waitFor();
    await input.press("ArrowLeft");
    await options.filter({ hasText: "Geometry" }).waitFor();
    await input.fill("Integers");
    await options.filter({ hasText: "Integers" }).waitFor();
    assert.equal(await options.count(), 1);
    await input.press("Enter");
    await page.waitForURL(`${origin}/m1`);
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.waitForFunction(() => {
      const selection = window.getSelection();
      return selection?.isCollapsed && selection.anchorNode?.parentElement?.closest("h3")?.textContent.endsWith("Integers");
    });
    assert.deepEqual(await page.locator(".heading-number").allTextContents(), ["1\u00a0", "1.1\u00a0", "1.1.1\u00a0", "1.2\u00a0", "2\u00a0"]);
    // Opening a module leaves its sidebar sections folded; the chevron shows them.
    await page.getByRole("button", { name: "Expand sections of Algebra", exact: true }).click();
    const sections = page.getByRole("list", { name: "Sections of Algebra", exact: true });
    await sections.getByRole("button", { name: "1 Foundations", exact: true }).waitFor();
    assert.equal(await sections.getByRole("button", { name: "2 Geometry", exact: true }).count(), 1);
    assert.equal(await sections.getByText(/^H[1-6]?$/).count(), 0);
    const box = await page.locator(".tiptap h3").filter({ hasText: "Integers" }).boundingBox();
    assert.ok(box.y >= 0 && box.y < 700, `target visible: ${box.y}`);
    // The live editor outline follows the same path; also show its dark appearance.
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.keyboard.press("Meta+k");
    await options.filter({ hasText: "Algebra" }).hover();
    await input.press("Meta+Enter");
    await options.filter({ hasText: "Geometry" }).waitFor();
    await input.fill("Geometry");
    await input.press("Enter");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.waitForFunction(() => window.getSelection()?.anchorNode?.parentElement?.closest("h1")?.textContent.endsWith("Geometry"));
    await page.keyboard.press("Meta+k");
    await options.filter({ hasText: "Empty module" }).hover();
    await input.press("ArrowRight");
    await page.getByText("No headings", { exact: true }).waitFor();
    await input.press("ArrowLeft");
    await options.filter({ hasText: "Empty module" }).hover();
    await input.press("Enter");
    await page.waitForURL(`${origin}/m2`);
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.evaluate(async () => {
      const { queryClient } = await import("/src/lib/query-client.ts");
      queryClient.setQueryDefaults(["search-notes"], { retry: false });
      window.failSearch = true;
    });
    await page.keyboard.press("Meta+k");
    await input.fill("new module");
    await page.getByText("Could not search notes.", { exact: true }).waitFor();
    await options.filter({ hasText: "New module" }).waitFor();
    assert.equal(await page.getByText("No matches", { exact: true }).count(), 0);
    // Background indexing can refetch search while Playwright locates Retry.
    // Keep the backend offline until the actual click reaches the dialog.
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await page.getByRole("dialog").evaluate(dialog => {
      dialog.addEventListener("click", () => { window.failSearch = false; }, { capture: true, once: true });
    });
    await retry.click();
    await options.filter({ hasText: "Algebra" }).waitFor();
    const actions = page.getByRole("dialog").getByRole("button", { name: /^Actions/ });
    await input.fill("pending");
    await page.waitForFunction(() => typeof window.finishSearch === "function");
    await options.filter({ hasText: "Algebra" }).waitFor();
    assert.ok(await actions.isDisabled(), "stale results cannot open in a new window");
    await page.evaluate(() => window.finishSearch([{ module_id: "m2", name: "Empty module", name_marked: "Empty module", snippet: "" }]));
    await options.filter({ hasText: "Empty module" }).waitFor();
    await input.evaluate(element => element.setSelectionRange(1, 1));
    await input.press("ArrowRight");
    await input.press("Shift+ArrowRight");
    assert.equal(await input.inputValue(), "pending");
    assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [2, 3]);
    await actions.focus();
    await page.keyboard.press("Enter");
    await page.locator('[role="menuitem"]:focus').filter({ hasText: "Open note" }).waitFor();
    assert.equal(await input.getAttribute("aria-activedescendant"), null);
    await page.keyboard.press("ArrowDown");
    await page.locator('[role="menuitem"]:focus').filter({ hasText: "Browse sections" }).waitFor();
    await page.keyboard.press("Enter");
    await page.getByText("No headings", { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
    await page.close();
  } finally { await browser?.close(); await server.close(); }
});

// WebKitGTK and Safari have no CSS scroll anchoring, so ProseMirror keeps the
// empty placeholder line in place as the note fills, pushing the heading away.
test("a note with no saved position first opens at its top", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 300 } });
    await page.addInitScript(() => {
      // Playwright's WebKit is newer and has it; take it away.
      delete window.CSSStyleProperties?.prototype.overflowAnchor;
      document.addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", "<style>* { overflow-anchor: none !important }</style>"));
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra" }];
        // The note arrives after its empty editor is already on screen.
        if (command === "get_content") return new Promise(resolve => { window.deliver = state => resolve({ state, updates: [], files: [] }); });
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        return [];
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    await page.locator(".tiptap").waitFor();
    await page.waitForFunction(() => window.deliver);
    await page.evaluate(async () => {
      const { paletteContent } = await import("/tests/browser/palette-content.js");
      window.deliver(await paletteContent());
    });
    await page.locator(".tiptap h1").first().waitFor();
    assert.equal(await page.locator(".tiptap").evaluate(element => element.closest(".app-scroll-container").scrollTop), 0);
  } finally { await browser?.close(); await server.close(); }
});
