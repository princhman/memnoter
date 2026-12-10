import { browserHarness, waitForEditorSelection } from './support/browser.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { createServer, webkit } = browserHarness(import.meta.url);

test('foldable shortcut preserves selected blocks and markdown starts in the title', { timeout: 60_000 }, async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0, strictPort: false } });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/tables.html`);
    await page.waitForFunction(() => window.editor);
    const shortcut = await page.evaluate(() =>
      /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? 'Meta+Alt+Shift+f' : 'Control+Alt+Shift+f');
    await page.evaluate(() => {
      editor.commands.setContent('<p>Before</p><p><strong>First</strong> selected block</p><p>Second selected block</p><p>After</p>');
      const positions = [];
      editor.state.doc.forEach((node, pos) => positions.push(pos));
      editor.commands.setTextSelection({ from: positions[1] + 1, to: positions[2] + 5 });
      editor.view.focus();
    });
    await page.keyboard.press(shortcut);
    assert.equal(await page.locator('.foldable-block').count(), 1);
    assert.deepEqual(await page.evaluate(() => editor.getJSON().content.map(node => node.type)), ['paragraph', 'details', 'paragraph']);
    assert.equal(await page.locator('.foldable-block strong').textContent(), 'First');
    assert.equal(await page.locator('.foldable-block [data-type="detailsContent"]').textContent(), 'First selected blockSecond selected block');
    assert.equal(await page.locator('.foldable-block [data-type="detailsContent"]').isVisible(), true);
    await page.keyboard.type('Example title');
    assert.equal(await page.locator('summary').textContent(), 'Example title');
    await page.locator('.foldable-block-toggle').click();
    assert.equal(await page.locator('.foldable-block [data-type="detailsContent"]').isVisible(), false);

    await page.evaluate(() => {
      editor.commands.setContent('<p></p>');
      editor.commands.setTextSelection(1);
      editor.view.focus();
    });
    await page.keyboard.type('>>> ');
    assert.equal(await page.locator('.foldable-block').count(), 1);
    await page.keyboard.type('Markdown title');
    assert.equal(await page.locator('summary').textContent(), 'Markdown title');
    await page.evaluate(() => {
      editor.commands.setContent('<p>Current block</p>');
      editor.commands.setTextSelection(4);
      editor.view.focus();
    });
    await page.keyboard.press(shortcut);
    assert.equal(await page.locator('.foldable-block [data-type="detailsContent"]').textContent(), 'Current block');
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('real Enter keys continue after tables in folded headings and details', { timeout: 60_000 }, async () => {
  const server = await createServer({ logLevel: 'error', server: { port: 0, strictPort: false } });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/tables.html`);
    await page.waitForFunction(() => window.editor);
    await page.evaluate(() => {
      editor.commands.setContent('<h1>Root</h1><h2 data-toc-id="section">Section</h2><h3 data-toc-id="child">Child</h3><table><tr><td><p>Cell</p></td></tr></table><h2>Next</h2><p>Following</p>');
      editor.state.doc.forEach((node, pos) => {
        if (node.textContent === 'Section') editor.commands.setTextSelection(pos + node.nodeSize - 1);
      });
      editor.commands.setFolds(['section', 'child']);
      editor.view.focus();
    });
    await page.locator('table.section-hidden').waitFor({ state: 'hidden' });
    await waitForEditorSelection(page);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => editor.state.selection.$head.parent.type.name === 'paragraph' && editor.state.selection.$head.depth === 1);
    await page.keyboard.type('After table');
    assert.deepEqual(await page.locator('.tiptap > p').allTextContents(), ['After table', 'Following']);
    assert.equal(await page.locator('table').isVisible(), true);
    assert.equal(await page.locator('.section-hidden').count(), 0);
    await page.evaluate(() => {
      editor.state.doc.forEach((node, pos) => {
        if (node.type.name === 'heading' && node.textContent === 'Section') editor.commands.setTextSelection(pos + 2);
      });
    });
    const mod = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? 'Meta' : 'Control');
    await waitForEditorSelection(page);
    await page.keyboard.press(`${mod}+Enter`);
    await page.waitForFunction(() => editor.state.selection.$head.parent.type.name === 'heading' && !editor.state.selection.$head.parent.content.size);
    await page.keyboard.type('Sibling');
    assert.deepEqual(await page.locator('.tiptap > h2').allTextContents(), ['Section', 'Sibling', 'Next']);
    await page.evaluate(() => {
      editor.commands.setContent('<details><summary>Example</summary><div data-type="detailsContent"><table><tr><td><p>Cell</p></td></tr></table></div></details><p>Following</p>');
      editor.commands.setTextSelection(4);
      editor.view.focus();
    });
    await page.locator('[data-type="detailsContent"]').waitFor({ state: 'hidden' });
    await waitForEditorSelection(page);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => editor.state.selection.$head.parent.type.name === 'paragraph' && editor.state.selection.$head.node(-1).type.name === 'detailsContent');
    await page.keyboard.type('After details table');
    assert.deepEqual(await page.locator('[data-type="detailsContent"] > p').allTextContents(), ['After details table']);
    assert.equal(await page.locator('[data-type="detailsContent"] table').isVisible(), true);
  } finally {
    await browser?.close();
    await server.close();
  }
});
