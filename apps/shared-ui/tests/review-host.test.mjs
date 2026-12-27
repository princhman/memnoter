import { browserHarness } from "./support/browser.mjs";
import { installReviewHost } from "./support/review-host.mjs";
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createServer, webkit } = browserHarness(import.meta.url);

test('WK review host scrolls long questions and revealed answers within its viewport', async () => {
  const root = new URL('../', import.meta.url).pathname;
  const server = await createServer({ root, server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 600 } });
    await page.addInitScript(installReviewHost);
    await page.goto(`http://localhost:${server.httpServer.address().port}/review-native.html`);
    await page.waitForFunction(() => window.memnoterReview);
    // The same mounted WK host must follow appearance changes without reloading.
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark');
      const colors = await page.evaluate(() => ({
        scheme: document.documentElement.style.colorScheme,
        background: getComputedStyle(document.body).backgroundColor,
        foreground: getComputedStyle(document.body).color,
      }));
      assert.equal(colors.scheme, colorScheme);
      assert.equal(colors.background, 'rgba(0, 0, 0, 0)', 'Native background shows through');
    }
    for (const revealed of [false, true]) {
      await page.evaluate(revealed => window.loadCard({
        id: 'long', reps: 0, kind: 'basic',
        front: [{ type: 'text', text: 'Question line\n'.repeat(100) + 'Question end' }],
        back: [{ type: 'text', text: 'Answer line\n'.repeat(100) + 'Answer end' }],
      }, revealed), revealed);
      await page.waitForFunction(revealed => document.querySelectorAll('.card-face').length === (revealed ? 2 : 1), revealed);
      const face = page.locator('.card-face').last();
      await face.waitFor();
      await page.locator('main').evaluate(node => { node.scrollTop = node.scrollHeight; });
      const geometry = await face.evaluate(node => {
        const main = node.closest('main');
        const range = document.createRange();
        range.selectNodeContents(node);
        const last = [...range.getClientRects()].at(-1);
        return { scroll: main.scrollTop, bottom: last.bottom, viewport: innerHeight, pageScroll: scrollY };
      });
      assert.ok(geometry.scroll > 0, 'Long face must scroll internally');
      assert.ok(geometry.bottom <= geometry.viewport - 31, 'Last line must clear bottom padding');
      assert.equal(geometry.pageScroll, 0);
    }
    for (const [id, reps] of [['next', 0], ['next', 1]]) {
      await page.evaluate(({ id, reps }) => window.loadCard({
        id, reps, kind: 'basic',
        front: [{ type: 'text', text: id + reps + '\nQuestion line'.repeat(100) }],
        back: [{ type: 'text', text: 'Answer line\n'.repeat(100) }],
      }, false), { id, reps });
      await page.waitForFunction(({ id, reps }) =>
        document.querySelectorAll('.card-face').length === 1 &&
        document.querySelector('.card-face').textContent.startsWith(id + reps), { id, reps });
      assert.equal(await page.locator('main').evaluate(node => node.scrollTop), 0, 'New card attempt starts at the top');
      await page.locator('main').evaluate(node => { node.scrollTop = 300; });
      await page.evaluate(() => window.memnoterReview.reveal());
      await page.waitForFunction(() => document.querySelectorAll('.card-face').length === 2);
      assert.equal(await page.locator('main').evaluate(node => node.scrollTop), 300, 'Reveal preserves reading position');
    }
    // Later-today cards must be loaded even while no card is due now. This
    // exercises the same bridge entry point as Swift's native controls.
    await page.evaluate(() => window.loadCard({
      id: 'later', reps: 0, kind: 'basic', dueAt: Date.now() + 60_000,
      front: [{ type: 'text', text: 'Later today question' }],
      back: [{ type: 'text', text: 'Later today answer' }],
    }, false));
    await page.waitForFunction(() => window.__states.at(-1)?.canShowNow);
    const waiting = await page.evaluate(() => window.__states.at(-1));
    assert.equal(waiting.hasCard, false);
    assert.equal(waiting.laterToday.new, 1);
    assert.equal(waiting.counts.new, 0);
    await page.evaluate(() => window.memnoterReview.showNow());
    await page.getByText('Later today question', { exact: true }).waitFor();
    await page.evaluate(() => window.memnoterReview.reveal());
    await page.getByText('Later today answer', { exact: true }).waitFor();
    await page.waitForFunction(() => window.__states.at(-1)?.intervals.length === 4);
    await page.evaluate(() => window.memnoterReview.rate(4));
    await page.waitForFunction(() => window.__states.at(-1)?.canUndo);
    assert.equal(await page.evaluate(() => window.__states.at(-1).reviewed), 1);
    await page.evaluate(() => window.memnoterReview.undo());
    await page.waitForFunction(() => window.__states.at(-1)?.canRedo);
    const undone = await page.evaluate(() => window.__states.at(-1));
    assert.equal(undone.reviewed, 0);
    assert.equal(undone.laterToday.new, 1);
    assert.equal(undone.canUndo, false);
    await page.evaluate(() => window.memnoterReview.redo());
    await page.waitForFunction(() => window.__states.at(-1)?.canUndo && !window.__states.at(-1)?.canRedo);
    assert.equal(await page.evaluate(() => window.__states.at(-1).reviewed), 1);
    assert.deepEqual(await page.evaluate(() => window.__writes), ['review_card', 'undo_review', 'review_card']);
  } finally {
    await browser?.close();
    await server.close();

  }
});

test('a same-scope reload advances past a deleted card and clears native controls when empty', async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.addInitScript(installReviewHost);
    await page.goto(`http://localhost:${server.httpServer.address().port}/review-native.html`);
    await page.waitForFunction(() => window.memnoterReview);
    await page.evaluate(async () => {
      await window.loadCard({
        id: 'first', reps: 0, kind: 'basic',
        front: [{ type: 'text', text: 'First question' }],
        back: [{ type: 'text', text: 'First answer' }],
      }, true);
    });
    await page.getByText('First answer', { exact: true }).waitFor();
    await page.evaluate(async () => {
      window.__card = { ...window.__card, id: 'second', front: [{ type: 'text', text: 'Second question' }] };
      await window.memnoterReview.load('first0');
    });
    await page.getByText('Second question', { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await page.evaluate(() => window.__states.at(-1).revealed), false);
    await page.evaluate(async () => {
      window.__card = null;
      await window.memnoterReview.load('first0');
    });
    await page.getByRole('heading', { name: 'All caught up' }).waitFor();
    const state = await page.evaluate(() => window.__states.at(-1));
    assert.equal(state.hasCard, false);
    assert.equal(state.canShowNow, false);
    assert.equal(state.cardId, null);
    assert.deepEqual(state.counts, { new: 0, learning: 0, review: 0, laterToday: { new: 0, learning: 0, review: 0 } });
    await page.evaluate(async () => {
      window.__counts = [{ moduleId: 'first0', count: 0, new: 0, learning: 0, review: 0,
        laterNew: 0, laterLearning: 0, laterReview: 0, dailyLimit: { new: 3, review: 1 } }];
      await window.memnoterReview.load('first0');
    });
    await page.getByRole('heading', { name: 'Daily limit reached' }).waitFor();
    await page.getByText('3 new cards and 1 review waiting', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Study more' }).count(), 0);
    await page.evaluate(async () => {
      window.__counts = [];
      window.__unindexed = [{ id: 'first0', name: 'Missing note' }];
      await window.memnoterReview.load('first0');
    });
    await page.getByRole('heading', { name: 'No due cards in checked notes' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'All caught up' }).count(), 0);
    // Leaving the study returns to the review home and clears native controls.
    await page.getByRole('button', { name: 'Return to review' }).click();
    await page.waitForFunction(() => window.__states.at(-1).home === true);
    assert.equal(await page.getByRole('heading', { name: 'No due cards in checked notes' }).count(), 0);
  } finally {
    await browser?.close();
    await server.close();
  }
});
