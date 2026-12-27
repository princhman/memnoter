import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import * as Y from "yjs";
import { browserHarness, installTestBridge } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);

test("desktop toolbar spacing and Settings back navigation respect the platform and history", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const origin = `http://localhost:${server.httpServer.address().port}`;
    const newPage = async options => {
      const page = await browser.newPage(options);
      await page.route("https://api.github.com/repos/princhman/memnoter/releases/latest",
        route => route.fulfill({ status: 404, json: {} }));
      return page;
    };
    for (const platform of ["Win32", "Linux x86_64", "MacIntel"]) {
      for (const fullscreen of [false, true]) {
        const page = await newPage({ viewport: { width: 1000, height: 700 } });
        const setup = ({ platform, fullscreen }) => {
          Object.defineProperty(navigator, "platform", { value: platform });
          Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
          Object.defineProperty(navigator, "userAgent", { value: platform });
          window.installTestBridge({ tauri: { invoke: async (command, args) => {
            if (command === "plugin:window|is_fullscreen") return fullscreen;
            if (command.startsWith("plugin:")) return 1;
            if (command === "modules") return [{ id: "m1", name: "Algebra", heading_numbering: false }];
            if (command === "get_content") return { state: [], updates: [], files: [] };
            if (command === "add_update") return { id: 1, bytes: args.bytes };
            if (command === "spelling_languages") return { available: ["en-GB", "en-US"], selected: null };
            return [];
          } } });
        };
        await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${setup.toString()})(${JSON.stringify({ platform, fullscreen })});`);
        await page.goto(`${origin}/m1`);
        await page.locator(".tiptap[contenteditable=true]").waitFor();
        const toggle = page.getByRole("button", { name: "Toggle sidebar", exact: true });
        const expectedLeft = platform === "MacIntel" && !fullscreen ? 80 : 8;
        for (const collapsed of [false, true]) {
          if (collapsed) await toggle.click();
          await page.waitForFunction(expected => {
            const toggle = document.querySelector('button[aria-label="Toggle sidebar"]');
            return toggle?.getBoundingClientRect().x === expected;
          }, expectedLeft);
          assert.equal((await toggle.boundingBox()).x, expectedLeft, `${platform}, fullscreen=${fullscreen}, collapsed=${collapsed}`);
        }
        await toggle.click();
        await page.getByRole("link", { name: "Settings", exact: true }).click();
        await page.getByRole("searchbox", { name: "Search settings", exact: true }).waitFor();
        if (platform === "MacIntel") await page.getByRole("button", { name: "Back", exact: true }).click();
        else await page.goBack();
        await page.waitForURL(`${origin}/m1`);
        await page.locator(".tiptap[contenteditable=true]").waitFor();
        await page.close();
      }
    }
    // A direct launch has no previous route; Settings remains accessible from that entry.
    const direct = await newPage();
    await direct.addInitScript(`Object.defineProperty(navigator, "platform", { value: "MacIntel" }); window.installTestBridge = ${installTestBridge.toString()}; window.installTestBridge({ tauri: { invoke: async () => [] } });`);
    await direct.goto(`${origin}/settings`);
    await direct.getByRole("searchbox", { name: "Search settings", exact: true }).waitFor();
    assert.equal(await direct.getByRole("button", { name: "Back", exact: true }).isEnabled(), false);
    await direct.close();
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("Settings search opens card export and lets the user choose a module", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  const browser = await webkit.launch();
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra" }];
        if (command === "export_cards") {
          window.exportOptions = args.options;
          return { cards: 2 };
        }
        return [];
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/settings`);
    await page.getByRole("searchbox", { name: "Search settings" }).fill("export cards");
    await page.getByRole("button", { name: "Export cards", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Export cards" });
    await dialog.getByRole("button", { name: "Scope All modules" }).click();
    await page.getByRole("menuitem", { name: "Algebra", exact: true }).click();
    await dialog.getByRole("button", { name: "Export", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.exportOptions), {
      scope: { type: "module", id: "m1" }, format: "anki", includeScheduling: true,
    });
  } finally {
    await browser.close();
    await server.close();
  }
});


test("long breadcrumbs remain within the desktop header", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Computer Architecture and Concurrency ".repeat(12), heading_numbering: false }];
        if (command === "get_content") return { state: [], updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        return [];
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    await page.locator(".tiptap[contenteditable=true]").waitFor();
    const scope = page.getByRole("button", { name: "Select notes module", exact: true });
    await scope.click();
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitemradio").first().waitFor();
    const menuGeometry = await menu.evaluate(element => {
      const box = element.getBoundingClientRect();
      const label = element.querySelector('[title]');
      const range = document.createRange();
      range.selectNodeContents(label);
      return { left: box.left, right: box.right, width: box.width, viewport: innerWidth,
        lineHeight: parseFloat(getComputedStyle(label).lineHeight), labelHeight: range.getBoundingClientRect().height };
    });
    assert.ok(menuGeometry.width > (await scope.boundingBox()).width, "long menu labels determine width, rather than the trigger");
    assert.ok(menuGeometry.left >= 0 && menuGeometry.right <= menuGeometry.viewport);
    assert.ok(menuGeometry.labelHeight <= menuGeometry.lineHeight + 1, "one-line label remains readable without wrapping");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    for (const width of [1280, 800, 1100]) {
      await page.setViewportSize({ width, height: 800 });
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Toggle sidebar", exact: true }).click();
        await page.waitForTimeout(400);
        const box = await page.evaluate(() => {
          const h = document.querySelector("header").getBoundingClientRect();
          const c = document.querySelector('[data-slot="breadcrumb-list"]').getBoundingClientRect();
          return { top: c.top, bottom: c.bottom, ht: h.top, hb: h.bottom, height: h.height };
        });
        await page.waitForFunction(() => {
          const label = document.querySelector('[aria-label="Select notes module"] span[title]');
          const node = label?.lastChild;
          const shown = node?.textContent ?? "";
          const range = document.createRange();
          if (node) range.selectNodeContents(node);
          const used = range.getBoundingClientRect().width;
          // Both ends stay, and the cut fills the width, including after it grows back.
          return shown.includes("…") && shown.startsWith("Comp") && shown.endsWith("rency ")
            && used <= label.clientWidth + 0.5 && label.clientWidth - used < 30;
        });
        assert.equal(box.height, 32);
        assert.ok(box.top >= box.ht && box.bottom <= box.hb, JSON.stringify(box));
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("the desktop header shows flashcard Review in Notes and hides it in Questions and worksheets", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      if (!localStorage.getItem("app-state")) localStorage.setItem("app-state", JSON.stringify({ modulePageByModule: { m1: "questions" } }));
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra" }];
        if (command === "question_bank_enabled") return true;
        if (command === "question_bank_get") return {
          questions: { q: { title: "Linear equations", order: 0, revisionId: "r" } },
          revisions: { r: { questionId: "q", rootPartId: "p", parts: { p: { label: "", cropIds: [] } } } },
          attempts: { a: { title: "Algebra practice", questions: [{ questionId: "q", revisionId: "r" }] } },
          answers: {}, crops: {},
        };
        if (command === "worksheet_answer_documents_load") return args.leafPartIds.map(() => ({ document: [0, 0], expected: "empty", plainText: null }));
        if (command === "worksheet_answer_document_load") return { document: [0, 0], expected: "empty", plainText: null };
        if (command === "get_content") return { state: [], updates: [], files: [] };
        return [];
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    const header = page.locator("header");
    const review = header.locator('a[href^="/review"]');
    const resume = page.getByRole("button", { name: /^Resume Algebra practice/ });
    await resume.waitFor();
    await review.waitFor({ state: "hidden" });
    await resume.click();
    await header.getByRole("button", { name: "Finish", exact: true }).waitFor();
    const scroller = header.getByRole("navigation", { name: "Worksheet questions" });
    const question = scroller.getByRole("button", { name: "Question Linear equations", exact: true });
    assert.equal(await question.innerText(), "Linear equations");
    await review.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Toggle sidebar", exact: true }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("app-state")).sidebarOpen === false);
    await page.reload();
    await header.getByRole("button", { name: "Finish", exact: true }).waitFor();
    await page.locator('[data-slot="sidebar"][data-state="collapsed"]').waitFor({ state: "attached" });
    await question.waitFor();
    await review.waitFor({ state: "hidden" });
    assert.match(page.url(), /\/m1$/);
    await header.getByRole("button", { name: "Questions", exact: true }).click();
    await resume.waitFor();
    await review.waitFor({ state: "hidden" });
    await page.reload();
    await page.getByRole("region", { name: "Question bank", exact: true }).waitFor();
    const breadcrumb = header.getByRole("navigation", { name: "breadcrumb" });
    await breadcrumb.getByRole("button", { name: "Questions", exact: true }).waitFor();
    await review.waitFor({ state: "hidden" });
    await header.getByRole("button", { name: "Select module section" }).click();
    await page.getByRole("menuitemradio", { name: "Notes", exact: true }).click();
    await page.locator(".tiptap[contenteditable=true]").waitFor();
    await review.waitFor();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("app-state")).modulePageByModule.m1 === "notes");
    await page.reload();
    await page.locator(".tiptap[contenteditable=true]").waitFor();
    await breadcrumb.getByRole("button", { name: "Notes", exact: true }).waitFor();
    await review.waitFor();
  } finally {
    await server.close();
  }
});

test("a focused heading renders inline math in the desktop breadcrumb", async () => {
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", 1);
  heading.setAttribute("id", "ratios");
  heading.setAttribute("data-toc-id", "ratios");
  const formula = new Y.XmlElement("inlineMath");
  const tex = new Y.XmlText();
  tex.insert(0, String.raw`\frac{a}{b}`);
  formula.insert(0, [tex]);
  const prefix = new Y.XmlText();
  prefix.insert(0, "Ratios ");
  heading.insert(0, [prefix, formula]);
  doc.getXmlFragment("default").insert(0, [heading, new Y.XmlElement("paragraph")]);
  const state = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  try {
    await server.listen();
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
    page.setDefaultTimeout(8000);
    await page.addInitScript(state => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra" }];
        if (command === "get_content") return { state, updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        return [];
      } } });
    }, state);
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    await page.locator(".tiptap > h1").hover();
    await page.getByRole("toolbar", { name: "Heading controls" }).getByRole("button", { name: "Focus on this section" }).click();
    await page.locator(".tiptap > h1.section-focus-start").waitFor();
    const breadcrumb = page.locator("header [data-slot=breadcrumb-page]").filter({ hasText: "Ratios" });
    await breadcrumb.waitFor();
    await breadcrumb.locator(".katex .mfrac").waitFor();
  } finally {
    await server.close();
  }
});

test("the Notes breadcrumb returns from section focus to the whole note", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
    page.setDefaultTimeout(6000);
    await page.route("https://api.github.com/repos/princhman/memnoter/releases/latest",
      route => route.fulfill({ status: 404, json: {} }));

    const chapters = [
      ["Introduction", "An algorithm is a sequence of steps for solving a problem."],
      ["Searching", "Binary search narrows a sorted range by comparing its middle element with the target."],
      ["Sorting", "Merge sort combines sorted runs into increasingly larger sorted runs."],
    ];
    const doc = new Y.Doc();
    doc.getXmlFragment("default").insert(0, chapters.flatMap(([title, body]) => {
      const heading = new Y.XmlElement("heading");
      heading.setAttribute("level", 1);
      heading.insert(0, [new Y.XmlText(title)]);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(body)]);
      return [heading, paragraph];
    }));
    const state = Array.from(Y.encodeStateAsUpdate(doc));
    doc.destroy();

    const setup = state => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return null;
        if (command === "modules") return [{ id: "m1", name: "Algorithms", heading_numbering: false }];
        if (command === "get_content") return { state, updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        if (command === "question_bank_enabled") return true;
        if (command === "question_bank_get") return null;
        return [];
      } } });
    };
    const origin = `http://localhost:${server.httpServer.address().port}`;
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${setup.toString()})(${JSON.stringify(state)});`);
    await page.goto(`${origin}/m1`);

    const trigger = page.getByRole("button", { name: "Select module section" });
    const menu = page.getByRole("menu");
    const menuRows = menu.locator('[role="menuitem"], [role="menuitemradio"], [role="separator"]');
    const sectionLabels = ["Notes", "Review", "Questions", "Files", "Todo"];
    const sidebar = page.locator('[data-sidebar="sidebar"]');
    await sidebar.getByRole("button", { name: /^Todo/ }).waitFor();
    const sectionButtons = sidebar.getByRole("button", { name: /^(Review|Questions|Files|Todo)(?: |$)/ });
    assert.deepEqual((await sectionButtons.allTextContents()).map(text => text.match(/^[A-Za-z]+/)?.[0]), sectionLabels.slice(1));
    assert.equal(await sidebar.getByRole("button", { name: "Cards", exact: true }).count(), 0);
    assert.equal(await sidebar.getByRole("button", { name: "Statistics", exact: true }).count(), 0);
    assert.equal(await sidebar.getByText("Home", { exact: true }).count(), 0);
    const sectionCrumb = label => page.getByRole("navigation", { name: "breadcrumb" })
      .getByRole("button", { name: label, exact: true });
    const headings = page.locator(".tiptap > h1:visible");
    await headings.getByText("Searching", { exact: true }).waitFor();
    await trigger.click();
    await menu.getByRole("menuitemradio", { name: "Questions", exact: true }).waitFor();
    assert.deepEqual(await menuRows.allTextContents(), sectionLabels);
    await page.keyboard.press("Escape");

    for (const keyboard of [false, true]) {
      await headings.filter({ hasText: "Searching" }).hover();
      await page.getByRole("toolbar", { name: "Heading controls" })
        .getByRole("button", { name: "Focus on this section", exact: true }).click();
      await page.getByRole("navigation", { name: "breadcrumb" }).getByText("Searching", { exact: true }).waitFor();
      assert.deepEqual(await headings.allTextContents(), ["Searching"]);
      const headingTop = (await headings.first().boundingBox()).y;

      if (keyboard) await trigger.press("ArrowDown");
      else await trigger.click();
      await menu.getByRole("menuitemradio", { name: "Questions", exact: true }).waitFor();
      assert.deepEqual(await menuRows.allTextContents(), sectionLabels);
      if (keyboard) {
        for (const label of sectionLabels) {
          const item = menu.getByRole("menuitemradio", { name: label, exact: true });
          await page.waitForFunction(label => document.activeElement?.textContent === label, label);
          assert.equal(await item.evaluate(node => node === document.activeElement), true, `focuses ${label}`);
          await page.keyboard.press("ArrowDown");
        }
      }
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      if (keyboard) await sectionCrumb("Notes").press("Enter");
      else await sectionCrumb("Notes").click();

      await headings.filter({ hasText: "Introduction" }).waitFor();
      assert.deepEqual(await headings.allTextContents(), chapters.map(([title]) => title));
      const restoredTop = (await headings.filter({ hasText: "Searching" }).boundingBox()).y;
      assert.ok(Math.abs(restoredTop - headingTop) <= 1, "keeps the focused chapter at its reading position");
    }

    for (const [label, destination] of [
      ["Files", `${origin}/files?module=m1`],
      ["Questions", `${origin}/m1`],
      ["Review", `${origin}/review?module=m1`],
    ]) {
      await trigger.click();
      await menu.getByRole("menuitemradio", { name: label, exact: true }).click();
      await page.waitForURL(destination);
      await sectionCrumb(label).waitFor();
      await trigger.click();
      await menu.getByRole("menuitemradio", { name: "Notes", exact: true }).click();
      await sectionCrumb("Notes").waitFor();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("deep note breadcrumbs keep two headings, expose parents and ignore a side PDF", async () => {
  const server = await createServer({ logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    const doc = new Y.Doc();
    doc.getXmlFragment("default").insert(0, ["Foundations", "Numbers", "Systems", "Stack frames"].flatMap((title, i) => {
      const heading = new Y.XmlElement("heading");
      heading.setAttribute("level", i + 1);
      heading.insert(0, [new Y.XmlText(title)]);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(`Body of ${title}`)]);
      return [heading, paragraph];
    }));
    const state = Array.from(Y.encodeStateAsUpdate(doc));
    doc.destroy();
    await page.addInitScript(state => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra", heading_numbering: false }];
        if (command === "get_content") return { state, updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        if (command === "list_documents") return [{
          id: "side", moduleId: "m1", moduleName: "Algebra", name: "Side reader.pdf",
          kind: "pdf", contentId: "side-content", pageCount: 1, size: 1000, createdAt: 0, available: false,
        }];
        return [];
      } } });
    }, state);
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    await page.locator(".tiptap").waitFor();
    await page.locator(".tiptap h4").filter({ hasText: "Stack frames" }).hover();
    await page.getByRole("toolbar", { name: "Heading controls" }).getByRole("button", { name: "Focus on this section" }).click();
    const crumbs = page.getByRole("navigation", { name: "breadcrumb" });
    await crumbs.getByText("Stack frames", { exact: true }).waitFor();
    const labels = () => crumbs.locator('[data-slot="breadcrumb-item"]:visible').allTextContents();
    assert.deepEqual(await labels(), ["Algebra", "Notes", "More", "Systems", "Stack frames"]);
    assert.deepEqual(await crumbs.locator('[data-slot="breadcrumb-separator"]').allTextContents(), ["/", "›", "/", "/"]);
    await page.evaluate(async () => (await import("/src/lib/pdf-pane.ts")).openPdfPane("m1", "side"));
    await page.getByRole("complementary", { name: "Files", exact: true }).getByText("Side reader", { exact: true }).waitFor();
    assert.deepEqual(await labels(), ["Algebra", "Notes", "More", "Systems", "Stack frames"], "side PDF cannot replace or duplicate the primary note's path");
    await crumbs.getByRole("button", { name: "Show parent sections" }).click();
    const parents = page.getByRole("menu").getByRole("menuitem");
    await parents.first().waitFor();
    assert.deepEqual(await parents.allTextContents(), ["Foundations", "Numbers"]);
    await parents.getByText("Numbers", { exact: true }).click();
    await crumbs.getByText("Numbers", { exact: true }).waitFor();
    assert.equal(await crumbs.getByRole("button", { name: "Show parent sections" }).count(), 0);
    assert.deepEqual(await labels(), ["Algebra", "Notes", "Foundations", "Numbers"]);
  } finally { await browser?.close(); await server.close(); }
});

test("section shortcuts preserve module scope and global sidebar routes expose hints only on hover", async () => {
  const server = await createServer({ logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra", heading_numbering: false }];
        if (command === "get_content") return { state: [], updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        if (command === "question_bank_enabled") return true;
        if (command === "question_bank_get" || command === "question_bank_index") return null;
        return [];
      } } });
    });
    const origin = `http://localhost:${server.httpServer.address().port}`;
    await page.goto(`${origin}/m1`);
    await page.locator(".tiptap[contenteditable=true]").waitFor();
    const sidebar = page.locator('[data-sidebar="sidebar"]');
    const selectedModule = sidebar.getByRole("link", { name: "Algebra", exact: true });
    const sidebarSection = label => sidebar.locator("[data-sidebar=menu-button]").filter({ has: page.getByText(label, { exact: true }) });
    const sectionCrumb = label => page.getByRole("navigation", { name: "breadcrumb" })
      .getByRole("button", { name: label, exact: true });
    assert.equal(await sidebar.getByRole("button", { name: "Notes", exact: true }).count(), 0);
    const trigger = page.getByRole("button", { name: "Select module section" });
    await trigger.click();
    const menu = page.getByRole("menu");
    const notes = menu.getByRole("menuitemradio", { name: "Notes", exact: true });
    assert.equal(await notes.getAttribute("aria-checked"), "true");
    await menu.getByRole("menuitemradio", { name: "Files", exact: true }).hover();
    const selectedIndicator = '[data-slot="dropdown-menu-radio-item-indicator"] svg';
    await notes.locator(selectedIndicator).waitFor();
    assert.equal(await menu.locator(selectedIndicator).count(), 1, "only the selected row keeps its checkmark on hover");
    assert.equal(await menu.locator("kbd").count(), 0, "hints do not occupy menu rows");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    for (const [key, label, path] of [["f", "Files", "/files?module=m1"], ["q", "Questions", "/m1"], ["r", "Review", "/review?module=m1"], ["t", "Todo", "/todo?module=m1"]]) {
      await page.keyboard.press(`Alt+${key}`);
      await page.waitForURL(origin + path);
      await sectionCrumb(label).waitFor();
      assert.notEqual(await selectedModule.getAttribute("data-active"), null);
      assert.equal(await sidebarSection(label).getAttribute("data-active") !== null, label === "Review");
      await page.keyboard.press("Alt+n");
      await sectionCrumb("Notes").waitFor();
    }
    for (const [key, label, path] of [["f", "Files", "/files"], ["q", "Questions", "/questions"], ["r", "Review", "/review"], ["t", "Todo", "/todo"]]) {
      await page.keyboard.press(`Alt+Shift+${key}`);
      await page.waitForURL(origin + path);
      await sectionCrumb(label).waitFor();
      const global = sidebarSection(label);
      assert.notEqual(await global.getAttribute("data-active"), null);
      assert.equal(await selectedModule.getAttribute("data-active"), null);
      assert.equal(await global.locator("kbd").count(), 0);
      await global.hover();
      const tooltip = page.getByRole("tooltip").filter({ hasText: label });
      await tooltip.waitFor();
      assert.match(await tooltip.innerText(), new RegExp(`⌥⇧${key.toUpperCase()}`));
      await page.mouse.move(5, 5);
      await tooltip.waitFor({ state: "hidden" });
    }
    await page.keyboard.press("g"); await page.keyboard.press("n");
    assert.equal(page.url(), origin + "/todo", "old G sequences never navigate");
  } finally { await browser?.close(); await server.close(); }
});

test("question rows retain geometry during reorder and only a two-second valid hover opens a temporary fold", async () => {
  const server = await createServer({ logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra", heading_numbering: false }];
        if (command === "get_content") return { state: [], updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        if (command === "question_bank_enabled") return true;
        if (command === "question_bank_get") return {
          schemaVersion: 1,
          questions: { q1: { title: "1", order: 0, revisionId: "r1", deleted: false }, q2: { title: "2", order: 1, revisionId: "r2", deleted: false } },
          revisions: {
            r1: { questionId: "q1", rootPartId: "root1", crops: {}, parts: {
              root1: { parentId: null, order: 0, label: "", cropIds: [] },
              child: { parentId: "root1", order: 0, label: "a", cropIds: [] },
            } },
            r2: { questionId: "q2", rootPartId: "root2", crops: {}, parts: { root2: { parentId: null, order: 0, label: "", cropIds: [] } } },
          }, attempts: {}, answers: {},
        };
        return [];
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    await page.locator(".tiptap[contenteditable=true]").waitFor();
    await page.keyboard.press("Alt+q");
    const bank = page.getByRole("region", { name: "Question bank", exact: true });
    const target = bank.locator('[data-bank-row="m1:q1:root1"]');
    const child = bank.locator('[data-bank-row="m1:q1:child"]');
    await child.waitFor();
    const readingFolds = await page.evaluate(() => localStorage.getItem("bank-folds"));
    const readingLabel = await target.locator('[data-bank-drag-label]').boundingBox();
    await page.getByRole("button", { name: "Reorder questions", exact: true }).click();
    await child.waitFor({ state: "hidden" });
    const reorderLabel = await target.locator('[data-bank-drag-label]').boundingBox();
    assert.deepEqual([reorderLabel.width, reorderLabel.height], [readingLabel.width, readingLabel.height], "mode does not resize the existing label");
    assert.equal(await bank.getByRole("button", { name: /^Drag / }).count(), 0, "desktop rows need no separate grips");
    const source = bank.locator('[data-bank-row="m1:q2:root2"]');
    const [from, over] = await Promise.all([source.boundingBox(), target.boundingBox()]);
    await page.clock.install();
    await page.mouse.move(from.x + 45, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(over.x + 45, over.y + over.height / 2, { steps: 8 });
    await page.clock.runFor(1900);
    assert.equal(await child.count(), 0, "hover cannot open before two seconds");
    await page.clock.runFor(200);
    await child.waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("bank-folds")), readingFolds, "temporary hover never writes reading folds");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.clock.resume();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await child.waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("bank-folds")), readingFolds);
  } finally { await browser?.close(); await server.close(); }
});

test("switching notes keeps just-typed text and scroll, and closes the old note hidden", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    const note = name => {
      const doc = new Y.Doc();
      doc.getXmlFragment("default").insert(0, [...Array(80).keys()].map(index => {
        const block = new Y.XmlElement(index === 2 ? "mathBlock" : "paragraph");
        const text = new Y.XmlText();
        text.insert(0, index === 2 ? "x^2" : `${name} line ${index}`);
        block.insert(0, [text]);
        return block;
      }));
      return Array.from(Y.encodeStateAsUpdate(doc));
    };
    const states = { m1: note("Algebra"), m2: note("Biology") };
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${(states => {
      window.saved = { m1: [], m2: [] };
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Algebra" }, { id: "m2", name: "Biology" }];
        if (command === "get_content") return { state: states[args.moduleId], updates: window.saved[args.moduleId], files: [] };
        if (command === "add_update") {
          const update = { id: window.saved[args.moduleId].length + 1, bytes: args.bytes };
          window.saved[args.moduleId].push(update);
          return update;
        }
        return [];
      } } });
    }).toString()})(${JSON.stringify(states)});`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
    const editor = page.locator(".tiptap[contenteditable=true]");
    const open = async name => {
      await page.getByRole("link", { name, exact: true }).click();
      await editor.getByText(`${name} line 0`).waitFor();
    };
    await editor.getByText("Algebra line 0").waitFor();
    // Desktop loads the note fonts while idle, before any formula needs them.
    await page.waitForFunction(() => [...document.fonts].some(font => font.family.includes("KaTeX_Size2") && font.status === "loaded"));

    await page.evaluate(() => {
      const old = document.querySelector(".tiptap").editor;
      window.outgoing = { editor: old, destroyed: 0, laidOut: [] };
      const views = old.view.docView.children.filter(child => child.spec?.destroy);
      window.outgoing.views = views.length;
      for (const view of views) {
        const destroy = view.spec.destroy.bind(view.spec);
        view.spec.destroy = () => { window.outgoing.destroyed++; destroy(); };
      }
      const setProps = old.view.setProps.bind(old.view);
      old.view.setProps = props => {
        window.outgoing.laidOut.push(old.view.dom.getClientRects().length > 0);
        setProps(props);
      };
    });
    await editor.getByText("Algebra line 40").click();
    await page.keyboard.press("End");
    const scroller = page.locator(".app-scroll-container");
    const scrollTop = await scroller.evaluate(element => element.scrollTop);
    assert.ok(scrollTop > 0);
    await page.keyboard.type(" kept");
    await open("Biology");
    await page.waitForFunction(() => window.outgoing.editor.isDestroyed);
    const closed = await page.evaluate(() => ({ ...window.outgoing, editor: undefined }));
    assert.ok(closed.views > 0);
    assert.equal(closed.destroyed, closed.views, "every node view is destroyed");
    assert.ok(closed.laidOut.length && !closed.laidOut.includes(true), "the closing redraw happens while hidden");

    await open("Algebra");
    await editor.getByText("Algebra line 40 kept").waitFor();
    assert.ok(Math.abs(await scroller.evaluate(element => element.scrollTop) - scrollTop) <= 2, "the note returns to where it was scrolled");
    const stored = new Y.Doc();
    for (const bytes of [states.m1, ...await page.evaluate(() => window.saved.m1.map(update => Array.from(update.bytes)))]) {
      Y.applyUpdate(stored, new Uint8Array(bytes));
    }
    assert.match(stored.getXmlFragment("default").toString(), /Algebra line 40 kept/);
  } finally {
    await browser?.close();
    await server.close();
  }
});
