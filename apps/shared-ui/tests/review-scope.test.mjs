import * as Y from "yjs";
import { browserHarness } from "./support/browser.mjs";
// A grade still being written when the review switches module belongs to the
// old session: it must not put the old module's cards or undo history into
// the new one. Runs the app in WebKit against a fake Tauri backend.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);

const root = fileURLToPath(new URL("..", import.meta.url));
let server, browser, url;

before(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    server: { port: 0, strictPort: false },
    logLevel: "error",
    plugins: [{
      name: "review-test-harness",
      resolveId: (id) => id === "/test-harness" ? id : null,
      load: (id) => id === "/test-harness" ? `
        export { createElement } from "react";
        export { createRoot } from "react-dom/client";
        export { QueryClient, QueryClientProvider } from "@tanstack/react-query";
      ` : null,
    }],
  });
  await server.listen();
  browser = await webkit.launch();
  url = `http://localhost:${server.httpServer.address().port}`;
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test("a grade finishing after a scope change leaves the new review alone", async () => {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(() => {
    let callbacks = 0;
    const card = (id, moduleId, text) => ({
      id, moduleId, moduleName: moduleId === "a" ? "Alpha" : "Beta", section: [], kind: "basic",
      front: [{ type: "text", text }], back: [{ type: "text", text: "answer" }],
      dueAt: Date.now() - 60_000, stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0, learningStep: 0,
      state: 0, scheduleStatus: "new", lastReviewAt: null, reps: 0, lapses: 0, fsrsModel: null,
    });
    const cards = [card("a1", "a", "Alpha question"), card("b1", "b", "Beta question")];
    window.__grades = [];
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return callbacks;
        if (command === "modules") return [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }];
        if (command === "review_modules") return [["a", 1], ["b", 1]];
        if (command === "due_counts") return cards.map(c => ({
          moduleId: c.moduleId, count: 1, new: 1, learning: 0, review: 0, laterNew: 0, laterLearning: 0, laterReview: 0,
        }));
        if (command === "due_cards") return cards.filter((c) => !args.moduleId || c.moduleId === args.moduleId);
        // The grade's write waits until the test lets it finish.
        if (command === "review_card") return new Promise((resolve) => window.__grades.push(resolve));
        if (["list_documents", "due_counts", "unindexed_card_modules", "unindexed_modules", "search_notes", "card_schedules"].includes(command)) return [];
        return null;
      } } });

  });
  try {
    await page.goto(`${url}/review?module=a&today=true`);
    await page.getByText("Alpha question").waitFor();
    await page.keyboard.press("Space");
    await page.keyboard.press("1");
    await page.waitForFunction(() => window.__grades.length === 1);

    await page.getByRole("button", { name: "Select review module" }).click();
    await page.getByRole("menuitemradio", { name: "Beta" }).click();
    await page.evaluate(() => window.__grades[0]());

    await page.getByRole("button", { name: "Review today’s cards" }).click();
    await page.getByText("Beta question").waitFor();
    // Let anything the finished grade would do land.
    await page.waitForTimeout(300);
    assert.equal(await page.getByText("Alpha question").count(), 0);
    assert.ok(await page.getByRole("button", { name: "Undo" }).isDisabled());
  } finally {
    await page.close();
  }
});

test("cutoff reloads preserve the current answer, reviewed count and undo/redo", async () => {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    let callbacks = 0;
    const cards = ["First", "Second"].map((text, index) => ({
      id: text, moduleId: "a", moduleName: "Alpha", section: [], kind: "basic",
      front: [{ type: "text", text }], back: [{ type: "text", text: "answer" }],
      createdAt: Date.now(), dueAt: Date.now() - 60_000 + index,
      stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0, learningStep: 0,
      state: 0, scheduleStatus: "new", lastReviewAt: null, reps: 0, lapses: 0, fsrsModel: null,
    }));
    window.__loads = 0;
    window.__writes = [];
    let failedReads = 0;
    window.allowQueueReads = () => { failedReads = 0; };
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return callbacks;
        if (command === "modules") return [{ id: "a", name: "Alpha" }];
        if (command === "due_cards") {
          window.__loads++;
          if (failedReads > 0) {
            failedReads--;
            throw new Error("Queue read failed");
          }
          // The core reserves the displayed card's slot across the cutoff.
          return structuredClone(cards.filter((c) => c.dueAt <= args.now &&
            (args.createdAtCutoff == null || c.reps > 0 || c.id === args.retainedId)));
        }
        if (command === "card_schedules") return structuredClone(cards);
        if (command === "review_card" || command === "undo_review") {
          window.__writes.push(command);
          Object.assign(cards.find((c) => c.id === args.cardId), args.card ?? args.previous);
          if (command === "undo_review") failedReads = 1;
          else if (window.__writes.includes("undo_review") && window.__writes.length === 3) failedReads = Infinity;
        }
        if (["list_documents", "due_counts", "unindexed_card_modules", "unindexed_modules", "search_notes"].includes(command)) return [];
        return null;
      } } });

  });
  const toggle = async (enabled) => {
    const loads = await page.evaluate(() => window.__loads);
    await page.evaluate(async (enabled) => {
      const { setSkipCardsCreatedToday } = await import("/src/lib/store.ts");
      setSkipCardsCreatedToday(enabled);
    }, enabled);
    await page.waitForFunction((loads) => window.__loads > loads, loads);
    // Wait for the loaded queue to commit before exercising its controls.
    await page.waitForTimeout(100);
  };
  try {
    await page.goto(`${url}/review?module=a&today=true`);
    await page.getByText("First", { exact: true }).waitFor();
    await page.keyboard.press("Space");
    await page.keyboard.press("4");
    await page.getByText("Second", { exact: true }).waitFor();
    await page.keyboard.press("Space");
    await toggle(true);
    assert.equal(await page.getByText("Second", { exact: true }).count(), 1);
    assert.equal(await page.getByText("answer", { exact: true }).count(), 1);
    assert.ok(await page.getByRole("button", { name: "Undo", exact: true }).isEnabled());
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByText("First", { exact: true }).waitFor({ timeout: 5000 }).catch(async error => {
      assert.equal(await page.getByRole("alert").textContent({ timeout: 1000 }), null, "Undo should recover from the failed queue read");
      throw error;
    });
    assert.ok(await page.getByRole("button", { name: "Redo", exact: true }).isEnabled());
    await toggle(false);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor({ timeout: 5000 });
    assert.equal(await page.getByText("First", { exact: true }).count(), 0);
    await page.keyboard.press("Space");
    await page.keyboard.press("4");
    assert.deepEqual(await page.evaluate(() => window.__writes), ["review_card", "undo_review", "review_card"]);
    await page.evaluate(() => window.allowQueueReads());
    await retry.click();
    await page.getByText("Second", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__writes), ["review_card", "undo_review", "review_card"]);
        await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await page.getByText("You reviewed 2 cards.", { exact: true }).waitFor();
  } finally {
    await page.close();
  }
});

test("Redo replaces the current card when a learning card becomes due during the reload", async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install({ time: new Date("2026-11-05T12:00:00") });
    await page.addInitScript(() => {
      const card = (id, text, dueAt) => ({
        id, moduleId: "a", moduleName: "Alpha", section: [], kind: "basic",
        front: [{ type: "text", text }], back: [{ type: "text", text: "answer" }],
        dueAt, stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0, learningStep: 0,
        state: 0, scheduleStatus: "new", lastReviewAt: null, reps: 0, lapses: 0, fsrsModel: null,
      });
      const cards = [
        card("new", "New question", Date.now() - 1000),
        { ...card("learn", "Learning question", Date.now() + 300_000), state: 1, scheduleStatus: "learning", reps: 1 },
      ];
      let undone = false;
      let pauseQueueRead = false;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === "modules") return [{ id: "a", name: "Alpha" }];
        if (command === "due_cards") {
          if (pauseQueueRead) {
            pauseQueueRead = false;
            await new Promise(resolve => { window.finishRedoReload = resolve; });
          }
          return structuredClone(cards.filter(card => card.dueAt <= args.now));
        }
        if (command === "review_card" || command === "undo_review") {
          Object.assign(cards.find(card => card.id === args.cardId), args.card ?? args.previous);
          if (command === "undo_review") undone = true;
          else if (undone) pauseQueueRead = true;
          return null;
        }
        if (command.startsWith("plugin:")) return 1;
        return [];
      } } });
    });

    await page.goto(`${url}/review?module=a&today=true`);
    const newQuestion = page.getByText("New question", { exact: true });
    await newQuestion.waitFor();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await newQuestion.waitFor();

    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await page.waitForFunction(() => typeof window.finishRedoReload === "function");
    await page.clock.fastForward(301_000);
    await page.locator('[aria-label="1 learn, 0 due, 1 new, reviewing new"]').waitFor();
    await page.evaluate(() => window.finishRedoReload());

    const counts = page.locator('[aria-label^="1 learn, 0 due, 0 new"]');
    assert.equal(await counts.getAttribute("aria-label"), "1 learn, 0 due, 0 new, reviewing learn");
    await page.getByText("Learning question", { exact: true }).waitFor();
  } finally {
    await page.close();
  }
});

test("cutoff consumers update together across midnight and catch up after sleep", async () => {
  const page = await browser.newPage();
  await page.route("**/clock-probe", (route) => route.fulfill({ contentType: "text/html", body: '<div id="probe"></div>' }));
  try {
    await page.goto(`${url}/clock-probe`);
    await page.clock.install({ time: new Date("2026-11-05T12:00:00") });
    await page.evaluate(async () => {
      const { createElement: h, createRoot } = await import("/test-harness");
      const { useCreatedAtCutoff } = await import("/src/lib/card-sync.ts");
      function Probe() { return h("span", null, String(useCreatedAtCutoff())); }
      window.__root = createRoot(document.getElementById("probe"));
      window.__root.render(h("div", null, h(Probe), h(Probe)));
    });
    await page.waitForFunction(() => document.querySelectorAll("span").length === 2);
    await page.evaluate(async () => (await import("/src/lib/store.ts")).setSkipCardsCreatedToday(true));
    await page.waitForFunction(() => [...document.querySelectorAll("span")].every((s) => s.textContent !== "null"));
    await page.clock.fastForward(12 * 60 * 60 * 1000 + 100);
    await page.waitForFunction(() => [...document.querySelectorAll("span")].every((s) => +s.textContent === new Date().setHours(0, 0, 0, 0)));
    await page.clock.setSystemTime(new Date("2026-11-07T12:00:00"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => [...document.querySelectorAll("span")].every((s) => +s.textContent === new Date().setHours(0, 0, 0, 0)));
    await page.evaluate(async () => (await import("/src/lib/store.ts")).setSkipCardsCreatedToday(false));
    await page.waitForFunction(() => [...document.querySelectorAll("span")].every((s) => s.textContent === "null"));
  } finally {
    await page.close();
  }
});

test("counts keep previous data during cutoff fetches and unkeyed schedules update", async () => {
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  page.on("console", (message) => { if (message.type() === "error") console.error(message.text()); });
  await page.route("**/counts-probe", (route) => route.fulfill({ contentType: "text/html", body: '<div id="probe"></div>' }));
  try {
    await page.goto(`${url}/counts-probe`);
    await page.evaluate(async () => {
      let callbacks = 0;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
          if (command.startsWith("plugin:")) return callbacks;
          if (command === "due_counts") {
            if (args.createdAtCutoff !== null) return new Promise((resolve) => { window.__resolveCounts = resolve; });
            return [{ moduleId: "a", new: 3, learning: 0, review: 0, laterNew: 0, laterLearning: 0, laterReview: 0 }];
          }
          if (command === "card_schedules") return [{ id: "a", state: 0, createdAt: Date.now(), dueAt: 1, lastReviewAt: null }];
          return null;
        } } });
      const { createElement: h, createRoot, QueryClient, QueryClientProvider } = await import("/test-harness");
      const { useDueCounts, useCardSchedules } = await import("/src/lib/card-sync.ts");
      window.__schedules = [];
      const editor = { commands: { setCardSchedules: (cards) => window.__schedules.push(cards) } };
      function Probe() {
        useCardSchedules(editor, "a", true);
        return h("span", null, String(useDueCounts().total.new));
      }
      createRoot(document.getElementById("probe")).render(h(QueryClientProvider, { client: new QueryClient() }, h(Probe)));
    });
    await page.waitForFunction(() => document.querySelector("span")?.textContent === "3" && window.__schedules.length > 0);
    assert.equal(await page.evaluate(() => window.__schedules.at(-1)[0].dueAt), 1);
    await page.evaluate(async () => (await import("/src/lib/store.ts")).setSkipCardsCreatedToday(true));
    await page.waitForFunction(() => window.__resolveCounts && window.__schedules.at(-1)[0].dueAt > Date.now());
    assert.equal(await page.locator("span").textContent(), "3");
    await page.evaluate(() => window.__resolveCounts([{ moduleId: "a", new: 1, learning: 0, review: 0, laterNew: 2, laterLearning: 0, laterReview: 0 }]));
    await page.waitForFunction(() => document.querySelector("span")?.textContent === "1");
    await page.evaluate(async () => (await import("/src/lib/store.ts")).setSkipCardsCreatedToday(false));
    await page.waitForFunction(() => window.__schedules.at(-1)[0].dueAt === 1);
  } finally {
    await page.close();
  }
});

test("edit in note puts the caret after its sentence in a long note; counts read learn / due / new", async () => {
  const Y = await import('yjs');
  const doc = new Y.Doc();
  doc.getXmlFragment('default').insert(0, Array.from({ length: 75 }, (_, i) => {
    const block = new Y.XmlElement('paragraph'), text = new Y.XmlText();
    text.insert(0, i === 55 ? 'First {{Paris}} ' + 'A long paragraph before the target. '.repeat(650) + 'The capital of the UK is {{London}}! Another sentence follows.' : `Note paragraph ${i}`);
    block.insert(0, [text]);
    if (i === 55) block.setAttribute('cardId', 'target');
    return block;
  }));
  const state = [...Y.encodeStateAsUpdate(doc)];
  doc.destroy();
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: theme });
    await page.addInitScript(({ state, theme }) => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'question_bank_enabled') return true;
        if (command === 'modules') return [{ id: 'a', name: 'Geography' }];
        if (command === 'get_content') return { state, updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        if (command === 'due_counts') return [{ moduleId: 'a', count: 10, new: 5, learning: 2, review: 3, laterNew: 4, laterLearning: 6, laterReview: 7 }];
        if (command === 'due_cards') return [{
          id: 'target:c2', moduleId: 'a', moduleName: 'Geography', section: [], kind: 'cloze',
          front: [{ type: 'text', text: 'Go to the second cloze' }], back: [{ type: 'text', text: 'London' }],
          dueAt: Date.now() - 60000, stability: 0, difficulty: 0, scheduledDays: 0, learningStep: 0,
          state: 0, scheduleStatus: 'new', lastReviewAt: null, reps: 0, lapses: 0,
        }];
        return [];
      } } });
    }, { state, theme });
    try {
      await page.goto(`${url}/review?today=true`);
      await page.getByText('Go to the second cloze', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Edit card', exact: true }).count(), 0);
      const counts = page.locator('[aria-label="2 learn (+6 later today), 3 due (+7 later today), 5 new"]');
      await counts.first().waitFor();
      assert.equal((await counts.first().innerText()).replace(/\s/g, ''), '2+63+75');
      if (process.env.PROOF_DIR) {
        await page.screenshot({ path: `${process.env.PROOF_DIR}/PRI-316-${theme}.png` });
        await page.getByRole('button', { name: 'Check for updates', exact: true }).waitFor();
        await page.screenshot({ path: `${process.env.PROOF_DIR}/PRI-317-${theme}.png` });
      }
      await page.evaluate(async () => (await import('/src/lib/store.ts')).setModulePage('a', 'questions'));
      await page.locator("header.app-header").getByRole('button', { name: 'Edit in note', exact: true }).click();
      await page.waitForURL(`${url}/a`);
      await page.waitForFunction(() => {
        const selection = document.getSelection();
        if (!selection?.isCollapsed || !selection.anchorNode) return false;
        const before = document.createRange();
        before.setStart(selection.anchorNode.parentElement.closest('p'), 0);
        before.setEnd(selection.anchorNode, selection.anchorOffset);
        return before.toString().endsWith('{{London');
      });
      const geometry = await page.locator('[data-card-id="target"]').evaluate(node => {
        const scroll = node.closest('.app-scroll-container');
        const rect = document.getSelection().getRangeAt(0).getBoundingClientRect(), bounds = scroll.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, viewportTop: bounds.top, viewportBottom: bounds.bottom, scrollTop: scroll.scrollTop };
      });
      assert.ok(geometry.scrollTop > 0);
      assert.ok(geometry.top >= geometry.viewportTop && geometry.bottom <= geometry.viewportBottom);
      // A selection still opens the format bubble with its pressed state (PRI-343).
      await page.keyboard.press('Shift+Home');
      await page.getByRole('button', { name: 'Bold', exact: true }).click();
      await page.getByRole('button', { name: 'Bold', exact: true, pressed: true }).waitFor();
      if (process.env.PROOF_DIR) await page.screenshot({ path: `${process.env.PROOF_DIR}/PRI-343-${theme}.png` });
    } finally { await page.close(); }
  }
});

test('a list reveals each step before one grade, and undo restores one review', async () => {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const card = { id:'list', moduleId:'a', moduleName:'Alpha', section:[], kind:'basic', front:[{type:'text',text:'Name the phases'}], back:['Prophase','Metaphase','Anaphase'].map(text => ({type:'block',revealStep:true,children:[{type:'text',text}]})), dueAt:Date.now()-1000, stability:0, stabilityFast:0, difficulty:0, scheduledDays:0, learningStep:0, state:0, scheduleStatus:'new', lastReviewAt:null, reps:0, lapses:0, fsrsModel:null };
    window.writes = [];
    window.installTestBridge({tauri:{invoke: async (command,args) => {
      if (command.startsWith('plugin:')) return 1;
      if (command === 'due_cards') return [card];
      if (command === 'modules') return [{id:'a',name:'Alpha'}];
      if (command === 'review_card' || command === 'undo_review') window.writes.push(command);
      if (['list_documents','due_counts','unindexed_card_modules','unindexed_modules','search_notes','card_schedules'].includes(command)) return [];
      return null;
    }}});
  });
  try {
    await page.goto(`${url}/review?module=a&today=true`);
    await page.getByText('Name the phases').waitFor();
    for (const [index, text] of ['Prophase','Metaphase','Anaphase'].entries()) {
      assert.equal(await page.getByText(text,{exact:true}).count(),0);
      await page.keyboard.press('1');
      assert.deepEqual(await page.evaluate(() => window.writes),[]);
      await page.keyboard.press('Space');
      await page.getByText(text,{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(() => window.writes),[]);
      if (index < 2) assert.equal(await page.getByRole('button',{name:/^Good/}).count(),0);
    }
    await page.keyboard.press('3');
    await page.waitForFunction(() => window.writes.length === 1);
    assert.deepEqual(await page.evaluate(() => window.writes),['review_card']);
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.waitForFunction(() => window.writes.length === 2);
    assert.deepEqual(await page.evaluate(() => window.writes),['review_card','undo_review']);
    await page.getByText('Name the phases').waitFor();
    assert.equal(await page.getByText('Prophase',{exact:true}).count(),0);
  } finally { await page.close(); }
});

for (const scenario of ['deletion', 'schedule refresh']) {
  test(`review history follows ${scenario} outside the grade operation`, async () => {
    const page = await browser.newPage();
    try {
      await page.addInitScript(() => {
        const card = (id, offset) => ({
          id, moduleId: 'a', moduleName: 'Alpha', section: [], kind: 'basic',
          front: [{ type: 'text', text: id }], back: [{ type: 'text', text: 'answer' }],
          dueAt: Date.now() + offset, stability: 0, stabilityFast: 0, difficulty: 0,
          scheduledDays: 0, learningStep: 0, state: 0, scheduleStatus: 'new',
          lastReviewAt: null, reps: 0, lapses: 0, fsrsModel: null,
        });
        const cards = [card('graded', -120_000), card('updated', -60_000)];
        window.changeCards = (scenario) => {
          if (scenario === 'deletion') cards.shift();
          else {
            cards[1].dueAt += 30_000;
            cards.push(card('added', -10_000));
          }
          return cards[1]?.dueAt;
        };
        window.installTestBridge({ tauri: { invoke: async (command, args) => {
          if (command === 'due_cards') return structuredClone(cards.filter(card => card.dueAt <= args.now));
          if (command === 'card_schedules') return structuredClone(cards);
          if (command === 'review_card' || command === 'undo_review') {
            const target = cards.find(card => card.id === args.cardId);
            if (!target) throw new Error('Card was deleted');
            Object.assign(target, args.card ?? args.previous);
          }
          return [];
        } } });
      });
      await page.goto(`${url}/review?today=true`);
      const result = await page.evaluate(async scenario => {
        const { ReviewSession } = await import('/src/lib/review-session.ts');
        const session = new ReviewSession();
        await session.load();
        session.reveal();
        await session.rate(4);
        const graded = session.getSnapshot();
        const updatedDue = window.changeCards(scenario);
        await session.load();
        const refreshed = session.getSnapshot();
        await session.undo();
        const undone = session.getSnapshot();
        await session.redo();
        return { graded, refreshed, undone, redone: session.getSnapshot(), updatedDue };
      }, scenario);
      assert.equal(result.graded.canUndo, true);
      assert.deepEqual(result.graded.queue.map(card => card.id), ['updated']);
      if (scenario === 'deletion') {
        assert.equal(result.refreshed.canUndo, false);
        assert.equal(result.undone.error, null);
      } else {
        for (const snapshot of [result.undone, result.redone]) {
          assert.ok(snapshot.queue.some(card => card.id === 'added'), 'card added by refresh stays queued');
          assert.equal(snapshot.queue.find(card => card.id === 'updated').dueAt, result.updatedDue);
        }
        assert.equal(result.undone.queue.find(card => card.id === 'graded').reps, 0);
        assert.equal(result.redone.queue.some(card => card.id === 'graded'), false);
      }
    } finally {
      await page.close();
    }
  });
}

test("an empty review picks up the next day's cards with skip-today off", async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install({ time: new Date("2026-11-05T12:00:00") });
    await page.addInitScript(() => {
      const dueAt = new Date(2026, 10, 6, 1).getTime();
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === "modules") return [{ id: "a", name: "Alpha" }];
        if (command === "due_cards" && args.now >= dueAt) return [{
          id: "next", moduleId: "a", moduleName: "Alpha", section: [], kind: "basic",
          front: [{ type: "text", text: "Tomorrow's question" }], back: [],
          dueAt, state: 0, reps: 0,
        }];
        // The collection has a card; none is due until tomorrow.
        if (command === "card_schedules") return [{ id: "next" }];
        return [];
      } } });
    });
    await page.goto(`${url}/review?today=true`);
    await page.getByRole("heading", { name: "All caught up" }).waitFor();
    await page.clock.fastForward(14 * 60 * 60 * 1000);
    await page.getByText("Tomorrow's question").waitFor();
  } finally {
    await page.close();
  }
});

test("a missing image can be skipped, retried after sync and inspected by keyboard", async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      const front = {
        version: 1, fileId: "file", imageId: "image", targetMaskId: "target", revealed: false,
        masks: ["target", "other"].map((id, index) => ({
          id, shape: "rectangle", x: index / 2, y: 0, width: 0.5, height: 0.5,
        })),
      };
      window.installTestBridge({ tauri: { invoke: async command => {
        if (command === "due_cards") return [{
          id: "image:o:target", moduleId: "a", moduleName: "Alpha", section: [], kind: "occlusion",
          front, back: { ...front, revealed: true }, dueAt: 1, state: 0, reps: 0,
        }];
        if (command === "resolve_card_image") {
          if (!window.imageArrived) throw new Error("not yet synced");
          return "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"/>');
        }
        return [];
      } } });
    });
    await page.goto(`${url}/review?today=true`);
    await page.getByText(/Image unavailable/).waitFor();
    await page.keyboard.press("Space");
    assert.equal(await page.getByRole("button", { name: /Good/ }).count(), 0);
    await page.getByRole("button", { name: "Skip this card" }).click();
    await page.getByRole("button", { name: /Retry skipped cards/ }).click();
    await page.getByText(/Image unavailable/).waitFor();
    await page.evaluate(async () => {
      window.imageArrived = true;
      (await import("/src/lib/sync/file-requests.ts")).syncedFileArrived();
    });
    await page.getByRole("button", { name: /Show answer/ }).waitFor();
    const mask = page.getByRole("button", { name: "Show this area" });
    // Only the mask editor captures drags. Swiping a review image should scroll the card.
    assert.equal(await mask.evaluate(el => getComputedStyle(el.closest(".occlusion-frame")).touchAction), "auto");
    await mask.focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Cover this area" }).waitFor();
    await page.keyboard.press("Enter");
    await mask.waitFor();
    assert.ok(await page.getByRole("button", { name: /Show answer/ }).isVisible());
  } finally {
    await page.close();
  }
});

// Two new cards of one note, with a backend that applies grades and undos.
async function openReviewOfNote(page, home = false) {
  const note = new Y.Doc();
  note.getXmlFragment("default").insert(0, ["First", "Second"].map(name => {
    const block = new Y.XmlElement("paragraph");
    block.setAttribute("cardId", name);
    const text = new Y.XmlText();
    text.insert(0, `${name} :: answer`);
    block.insert(0, [text]);
    return block;
  }));
  await page.addInitScript((state) => {
    let callbacks = 0;
    const cards = ["First", "Second"].map((name, index) => ({
      id: name, moduleId: "a", moduleName: "Alpha", section: [], kind: "basic",
      front: [{ type: "text", text: name }], back: [{ type: "text", text: "answer" }],
      createdAt: 1, dueAt: Date.now() - 60_000 + index,
      stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0, learningStep: 0,
      state: 0, scheduleStatus: "new", lastReviewAt: null, reps: 0, lapses: 0, fsrsModel: null,
    }));
    window.__writes = [];
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
      if (command.startsWith("plugin:")) return ++callbacks;
      if (command === "modules") return [{ id: "a", name: "Alpha" }];
      if (command === "review_modules") return [["a", cards.length]];
      if (command === "due_counts") return [{
        moduleId: "a", count: 2, new: 2, learning: 0, review: 0, laterNew: 0, laterLearning: 0, laterReview: 0,
      }];
      if (command === "due_cards") {
        if (window.__holdQueue) {
          window.__holdQueue = false;
          await new Promise(resolve => { window.__releaseQueue = resolve; });
          delete window.__releaseQueue;
        }
        return structuredClone(cards.filter(card => card.dueAt <= args.now));
      }
      if (command === "card_schedules") return structuredClone(cards);
      if (command === "browse_cards") return { cards: [], ids: [], total: 0, scopeTotal: 0 };
      if (command === "set_card_state") {
        const edit = args.edits[0];
        for (const id of args.cardIds) cards.find(card => card.id === id).metadata = { flag: edit.value, tags: [] };
        window.__writes.push(`${args.cardIds.join(",")} ${edit.field} ${edit.value}`);
        return [{}];
      }
      if (command === "get_content") return { state, updates: [], files: [] };
      if (command === "review_card" || command === "undo_review") {
        window.__writes.push(command === "review_card" ? `${args.cardId} ${args.log.rating}` : `undo ${args.cardId}`);
        Object.assign(cards.find(card => card.id === args.cardId), args.card ?? args.previous);
        return null;
      }
      if (command === "add_update") return { id: 1, bytes: args.bytes };
      if (["sync_cards", "index_note", "list_documents", "due_counts", "unindexed_card_modules", "unindexed_modules", "search_notes", "sidebar_items"].includes(command)) return [];
      return null;
    } } });
  }, Array.from(Y.encodeStateAsUpdate(note)));
  await page.goto(`${url}/review?module=a${home ? "" : "&today=true"}`);
  if (home) await page.getByRole("button", { name: "Review today’s cards" }).waitFor();
  else await page.getByText("First", { exact: true }).waitFor();
}

test("Review home stays visible through a quick queue load and shows status for a slow one", async () => {
  const page = await browser.newPage();
  try {
    await openReviewOfNote(page, true);
    const home = page.getByRole("region", { name: "Review one part" });
    const loading = page.getByRole("status").filter({ hasText: "Loading cards…" });
    const card = page.getByRole("region", { name: "Review card" });
    const holdQueue = () => page.evaluate(() => { window.__holdQueue = true; });
    const releaseQueue = () => page.evaluate(() => window.__releaseQueue());

    await holdQueue();
    await page.keyboard.press("Space");
    await page.waitForFunction(() => !!window.__releaseQueue);
    assert.ok(await home.isVisible());
    assert.equal(await loading.count(), 0);
    await releaseQueue();
    await card.waitFor();
    assert.equal(await loading.count(), 0);

    await page.getByRole("button", { name: /^(Back to Review|Back)$/ }).click();
    await page.getByRole("button", { name: "Resume today’s review" }).waitFor();
    await holdQueue();
    await page.keyboard.press("Enter");
    await loading.waitFor();
    assert.equal(await home.count(), 0);
    await releaseQueue();
    await card.waitFor();
    assert.equal(await loading.count(), 0);
  } finally {
    await page.close();
  }
});

test("Space and Enter grade Good once, and controls left by a click give the keys back", async () => {
  // This browser fixture exercises DOM shortcuts without a native macOS app menu.
  const page = await browser.newPage({ userAgent: "Linux x86_64" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Linux x86_64" });
  });
  try {
    await openReviewOfNote(page);
    const good = page.getByRole("button", { name: /^Good/ });
    const writes = expected => page.waitForFunction(expected => JSON.stringify(window.__writes) === expected, JSON.stringify(expected));
    // A held key reveals, and goes no further.
    await page.keyboard.down("Space");
    await good.waitFor();
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    assert.deepEqual(await page.evaluate(() => window.__writes), []);
    await page.keyboard.press("Space");
    await writes(["First 3"]);
    await page.getByText("Second", { exact: true }).waitFor();
    await page.keyboard.press("Enter");
    await good.waitFor();
    await page.keyboard.press("Enter");
    await writes(["First 3", "Second 3"]);

    // Clicking Undo must not leave Space pressing it again.
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await undo.click();
    await writes(["First 3", "Second 3", "undo Second"]);
    await page.getByText("Second", { exact: true }).waitFor();
    await page.keyboard.press("Space");
    await good.waitFor();
    assert.equal((await page.evaluate(() => window.__writes)).length, 3);

    // Nor a closed scope menu opening it again.
    await page.getByRole("button", { name: "Select review module" }).click();
    await page.getByRole("menu").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
    await page.keyboard.press("Space");
    await writes(["First 3", "Second 3", "undo Second", "Second 3"]);
    assert.equal(await page.getByRole("menu").count(), 0);

    await page.keyboard.press("Control+z");
    await writes(["First 3", "Second 3", "undo Second", "Second 3", "undo Second"]);
    await page.getByText("Second", { exact: true }).waitFor();
    await page.keyboard.press("Control+Shift+Z");
    await writes(["First 3", "Second 3", "undo Second", "Second 3", "undo Second", "Second 3"]);
    await page.getByRole("heading", { name: /Next card|All caught up/ }).waitFor();
    await page.keyboard.press("Control+z");
    await page.getByText("Second", { exact: true }).waitFor();
    await page.keyboard.press("Control+y");
    await page.getByRole("heading", { name: /Next card|All caught up/ }).waitFor();
    assert.equal((await page.evaluate(() => window.__writes)).length, 8);

    // A button reached with Tab still answers to Space.
    await page.locator("body").click({ position: { x: 5, y: 400 } });
    for (let i = 0; i < 40 && !await undo.evaluate(el => el === document.activeElement); i++) await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.waitForFunction(() => window.__writes.length === 9);
    assert.equal(await page.evaluate(() => window.__writes[8]), "undo Second");
  } finally {
    await page.close();
  }
});

test("editing a card from review opens a caret on it and comes back to the same session", async () => {
  const page = await browser.newPage();
  try {
    await openReviewOfNote(page);
    const good = page.getByRole("button", { name: /^Good/ });
    await page.keyboard.press("Space");
    await good.waitFor();
    await page.keyboard.press("Space");
    await page.getByText("Second", { exact: true }).waitFor();
    await page.keyboard.press("Space");
    await good.waitFor();
    await page.keyboard.press("e");
    await page.waitForFunction(() => {
      const selection = getSelection();
      return document.activeElement?.classList.contains("tiptap") && selection.isCollapsed &&
        selection.anchorNode.textContent.endsWith("answer") && selection.anchorOffset === selection.anchorNode.textContent.length &&
        selection.anchorNode.parentElement.closest("p").textContent.startsWith("Second");
    });
    await page.getByRole("link", { name: "Back to review" }).or(page.getByRole("button", { name: "Back to review" })).click();
    await page.getByText("Second", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Good/ }).count(), 1);
    assert.ok(await page.getByRole("button", { name: "Undo", exact: true }).isEnabled());

    // A trip to the home parks the same card and its undo history.
    const breadcrumb = page.getByRole("navigation", { name: "breadcrumb" });
    await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByRole("button", { name: "Resume today’s review" }).click();
    await page.getByText("Second", { exact: true }).waitFor();
    await good.waitFor();
    assert.ok(await page.getByRole("button", { name: "Undo", exact: true }).isEnabled());
  } finally {
    await page.close();
  }
});

test("the Review hub keeps its card and clears the controls with a bottom-right undo toast", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 }, reducedMotion: "reduce" });
  try {
    await openReviewOfNote(page);
    const header = page.locator("header.app-header");
    const breadcrumb = header.getByRole("navigation", { name: "breadcrumb" });
    const good = page.getByRole("button", { name: /^Good/ });
    const cards = page.getByRole("button", { name: "Cards", exact: true });
    assert.equal(await header.getByRole("button", { name: "Cards", exact: true }).count(), 0);
    const actions = header.getByRole("button", { name: "More card actions" });
    const redFlag = header.getByRole("img", { name: "Red flag" });
    await header.getByRole("button", { name: "Edit in note" }).waitFor();
    assert.equal(await header.getByRole("button", { name: "Statistics" }).count(), 0);
    assert.equal((await header.boundingBox()).height, 32);
    await page.getByRole("button", { name: "Show answer" }).click();
    await good.click();
    await page.getByText("Second", { exact: true }).waitFor();
    const showAnswer = page.getByRole("button", { name: "Show answer" });
    await showAnswer.waitFor();
    const buttonPosition = await actions.boundingBox();
    await actions.click();
    await page.getByRole("menuitem", { name: "Flag", exact: true }).hover();
    await page.getByRole("menuitemradio", { name: "Red", exact: true }).click();
    await redFlag.waitFor();
    assert.deepEqual(await actions.boundingBox(), buttonPosition);
    assert.deepEqual(await page.evaluate(() => window.__writes), ["First 3", "Second flag 1"]);

    const toaster = page.locator('[data-sonner-toaster][data-x-position="right"][data-y-position="bottom"]');
    const toast = toaster.locator('[data-sonner-toast][data-mounted="true"]').filter({ hasText: "Flagged red" });
    const undoToast = toast.getByRole("button", { name: "Undo", exact: true });
    await undoToast.waitFor();
    const appearance = element => {
      const { fontFamily, fontSize } = getComputedStyle(element);
      return { fontFamily, fontSize };
    };
    const buttonAppearance = await page.evaluate(async () => {
      const { buttonVariants } = await import("/src/components/ui/button.tsx");
      const button = document.createElement("button");
      button.className = buttonVariants({ size: "sm", variant: "secondary" });
      document.body.append(button);
      const { fontFamily, fontSize } = getComputedStyle(button);
      button.remove();
      return { fontFamily, fontSize };
    });
    assert.deepEqual(await undoToast.evaluate(appearance), buttonAppearance);
    assert.equal(await toast.evaluate(element => getComputedStyle(element).fontFamily), buttonAppearance.fontFamily);
    const below = ({ y, height }) => y + height;
    const toastPosition = await toast.boundingBox();
    assert.equal(toastPosition.x + toastPosition.width, 900 - 16);
    assert.ok(below(toastPosition) + 16 <= (await showAnswer.boundingBox()).y);
    await showAnswer.click();
    await good.waitFor();
    assert.deepEqual(await actions.boundingBox(), buttonPosition);
    const again = await page.getByRole("button", { name: /^Again/ }).boundingBox();
    assert.ok(again.y < (await good.boundingBox()).y, "grades use two rows at 900px");
    assert.ok(below(toastPosition) + 16 <= again.y);
    assert.deepEqual(await toast.boundingBox(), toastPosition);
    assert.equal(await toast.count(), 1);

    const resumed = async () => {
      await page.waitForURL(`${url}/review?module=a`);
      await page.getByRole("button", { name: "Resume today’s review" }).click();
      await page.getByText("Second", { exact: true }).waitFor();
      await good.waitFor();
      await redFlag.waitFor();
      assert.ok(await page.getByLabel("Undo", { exact: true }).isEnabled());
    };
    await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
    await cards.click();
    await page.waitForURL(`${url}/cards?module=a`);
    await breadcrumb.getByText("Cards", { exact: true }).waitFor();
    await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
    await resumed();

    await page.keyboard.press("Alt+c");
    await page.waitForURL(`${url}/cards?module=a`);
    await page.getByRole("button", { name: /^(Back to Review|Back)$/ }).click();
    await resumed();

    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+k`);
    await page.getByRole("combobox", { name: "Search modules and commands" }).fill("go to cards");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${url}/cards?module=a`);
    await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
    await resumed();
  } finally {
    await page.close();
  }
});

test("module settings inherit and reset while custom practice keeps its own count and finish", async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      const card = {
        id: "cram", moduleId: "a", moduleName: "Alpha", section: [], kind: "basic",
        front: [{ type: "text", text: "Flagged question" }], back: [{ type: "text", text: "Flagged answer" }],
        dueAt: Date.now() - 1_000, queueDueAt: 0, stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0,
        learningStep: 0, state: 0, scheduleStatus: "new", lastReviewAt: null, reps: 0, lapses: 0, fsrsModel: null,
      };
      const options = {
        global: {
          newPerDay: 5, reviewsPerDay: null, wholeDayAtOnce: false, dayStartHour: 4, desiredRetention: 0.9,
          burySiblings: false, newCardOrder: "created", maxInterval: 36_500, leechThreshold: 8, leechAction: "off",
        },
        overrides: {},
      };
      window.__writes = [];
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "a", name: "Alpha" }];
        if (command === "study_options") return structuredClone(options);
        if (command === "set_study_options") {
          const fields = options.overrides[args.moduleId] ??= {};
          Object.assign(fields, args.patch);
          for (const field of args.inherit ?? []) delete fields[field];
          return null;
        }
        if (command === "study_selection_count") return args.selection.flag === 1 || args.selection.random ? 1 : 0;
        if (command === "preview_extra_new_cards") return 10;
        if (command === "study_day") return { start: Date.now() - 100_000, end: Date.now() + 100_000 };
        if (command === "due_cards") return args.selection?.flag === 1 ? [card] : [];
        if (command === "due_counts") return [{ moduleId: "a", count: 0, new: 0, learning: 0, review: 0,
          laterNew: 0, laterLearning: 0, laterReview: 0, dailyLimit: { new: 164, review: 0 } }];
        if (command === "review_modules") return [["a", 1]];
        if (command === "card_schedules") return [card];
        if (command === "review_card") window.__writes.push(command);
        return [];
      } } });
    });
    await page.goto(`${url}/review?module=a`);
    const limited = page.getByText("Daily limit reached", { exact: true });
    await limited.waitFor();
    assert.equal(await page.getByText("All caught up", { exact: true }).count(), 0);

    const scope = page.getByRole("button", { name: "Select review module" });
    await scope.click();
    await page.getByRole("menuitem", { name: "Study settings" }).click();
    const dialog = page.getByRole("dialog");
    const limit = dialog.getByRole("spinbutton", { name: "New cards per day", exact: true });
    assert.equal(await limit.inputValue(), "5");
    await limit.fill("");
    await limit.press("Enter");
    const reset = dialog.getByRole("button", { name: "Reset New cards per day to inherited" });
    await reset.waitFor();
    assert.equal(await limit.getAttribute("placeholder"), "No limit");
    await reset.click();
    await reset.waitFor({ state: "detached" });
    assert.equal(await limit.inputValue(), "5");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Study more", exact: true }).click();
    const ahead = dialog.getByRole("button", { name: /Review ahead, 0 cards, No reviews due/ });
    await ahead.waitFor();
    assert.equal(await ahead.isDisabled(), true);
    assert.equal(await dialog.getByRole("checkbox", { name: "Reschedule reviews studied ahead" }).isChecked(), false);
    await dialog.getByRole("button", { name: "Study by flag, 1 card", exact: true }).click();
    const header = page.locator("header.app-header");
    await header.getByText("Red flag", { exact: true }).waitFor();
    await header.getByText("1 left", { exact: true }).waitFor();
    assert.equal(await header.locator('[aria-label*=" learn,"]').count(), 0);
    await page.getByRole("button", { name: /^Show answer/ }).click();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await page.getByRole("heading", { name: "Study session finished" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__writes), []);
    await page.getByRole("button", { name: "Return to review" }).click();
    await limited.waitFor();
  } finally {
    await page.close();
  }
});

test("the empty Review home offers importing while an idle collection offers practice", async () => {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const idle = location.search.includes("module=a");
    window.installTestBridge({ tauri: { invoke: async command => {
      if (command === "modules") return [{ id: "a", name: "Alpha" }];
      if (command === "review_modules") return idle ? [["a", 1]] : [];
      return [];
    } } });
  });
  try {
    await page.goto(`${url}/review`);
    const header = page.locator("header.app-header");
    await page.getByText("No cards yet", { exact: true }).waitFor();
    await header.getByRole("button", { name: "Cards", exact: true }).waitFor();
    await page.getByRole("button", { name: "Import cards", exact: true }).click();
    await page.getByRole("dialog", { name: "Import cards" }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Activity" }).count(), 0);
    await page.goto(`${url}/review?module=a`);
    await header.getByText("No cards due", { exact: true }).waitFor();
    await header.getByRole("button", { name: "Study more", exact: true }).click();
    await page.getByRole("dialog", { name: "Study more" }).waitFor();
  } finally { await page.close(); }
});
