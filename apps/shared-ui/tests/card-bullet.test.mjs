import { browserHarness } from "./support/browser.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { createServer, webkit } = browserHarness(import.meta.url);

const li = (text, nested = "") => `<li><p>${text}</p>${nested}</li>`;
const content = `<ul>${li("Plain")}${li("One :: 1", `<ul>${li("Two :: 2", `<ul>${li("Three :: 3")}</ul>`)}</ul>`)}</ul>`
  + `<ol>${li("Numbered :: 4")}</ol>`;

// The bullet shapes a list can have: disc, circle, square and a wider dash.
const shapes = ["disc", "circle", "square", '"\\2013  "'];

test(`a bulleted flashcard's dot stands in for its bullet`, async () => {
  const server = await createServer({ logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/editor.html`);
    await page.waitForFunction(() => window.editor);
    await page.locator("#editor").evaluate((host) => { host.style.margin = "0 0 0 120px"; });
    await page.evaluate(async (content) => {
      const { cardSnapshot } = await import("/src/lib/cards.ts");
      window.editor.commands.setContent(content);
      window.edits = [];
      const schedules = cardSnapshot(window.editor.state.doc)
        .map(({ id }) => ({ id, state: 2, dueAt: 10, createdAt: 0, lastReviewAt: 0 }));
      window.editor.commands.setCardSchedules(schedules, 0, (ids, edits) => window.edits.push(edits[0].field));
    }, content);

    const measure = () => page.evaluate(() => [...document.querySelectorAll(".tiptap li")].map((item) => {
      const dot = item.querySelector(":scope > p > .card-info");
      const box = dot?.getBoundingClientRect();
      const left = item.getBoundingClientRect().left;
      return {
        text: item.firstElementChild.textContent,
        hidden: getComputedStyle(item, "::marker").color === "rgba(0, 0, 0, 0)",
        left,
        dot: box && { from: box.left - left, to: box.right - left, opacity: getComputedStyle(dot).opacity },
      };
    }));

    let first;
    for (const shape of shapes) {
      await page.evaluate((shape) => {
        for (const list of document.querySelectorAll(".tiptap ul")) list.style.listStyleType = shape;
      }, shape);
      const [plain, one, two, three, numbered] = await measure();
      assert.equal(plain.hidden, false, "a plain item keeps its bullet");
      for (const item of [one, two, three]) {
        assert.equal(item.hidden, true, `${item.text} hides its ${shape} bullet`);
        assert.equal(item.dot.opacity, "1", "the dot shows without hover");
        assert.ok(item.dot.from >= -25 && item.dot.to <= 0, `the dot sits in the bullet column: ${JSON.stringify(item.dot)}`);
      }
      assert.equal(numbered.hidden, false, "a numbered item keeps its number");
      assert.ok(numbered.dot.to < -20, "a numbered item's dot stays in the margin");
      const positions = [plain, one, two, three, numbered].map(({ left, dot }) => [left, dot?.from]);
      first ??= positions;
      assert.deepEqual(positions, first, "the shape moves neither text nor dots");
    }

    for (const text of ["One", "Two", "Three"]) {
      const dot = page.locator(`.tiptap li > p:has-text("${text} :: ") > .card-info`);
      await dot.hover();
      await dot.getByRole("button", { name: "Suspend" }).click();
      await dot.getByRole("button", { name: "Flag" }).click();
      await dot.getByRole("button", { name: /flag/i }).nth(1).click();
      await page.mouse.move(700, 600);
    }
    assert.deepEqual(await page.evaluate(() => window.edits), ["suspended", "flag", "suspended", "flag", "suspended", "flag"]);
  } finally {
    await browser?.close();
    await server.close();
  }
});
