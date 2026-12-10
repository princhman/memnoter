import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { browserHarness } from './support/browser.mjs';
const { createServer, webkit } = browserHarness(import.meta.url);
let server, browser, page;
before(async () => {
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen(); browser = await webkit.launch(); page = await browser.newPage();
  await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html?sidebar-sections`);
  await page.waitForFunction(() => !!window.editor);
});
after(async () => { await browser?.close(); await server?.close(); });
const levels = () => page.evaluate(() => editor.getJSON().content.filter(n => n.type === 'heading').map(n => n.attrs.level));
async function setup(values, empty = false) {
  await page.evaluate(({ values, empty }) => {
    editor.commands.setContent({ type: 'doc', content: [
      ...(empty ? [{ type: 'paragraph' }] : []),
      ...values.map((level, i) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: `Section ${i + 1} (h${level})` }] })),
    ] });
    editor.commands.setTextSelection(1); editor.view.focus();
  }, { values, empty });
}
test('PRI-342: insert title adopts only the next section', async () => {
  await setup([1, 2, 3, 4, 1], true);
  if (process.env.PROOF_DIR) await page.waitForTimeout(800);
  await page.keyboard.type('/insert title');
  await page.getByRole('option', { name: /Insert heading above/ }).click();
  await page.keyboard.type('New parent');
  assert.deepEqual(await levels(), [1, 2, 3, 4, 5, 1]);
  if (process.env.PROOF_DIR) await page.waitForTimeout(1000);
});
test('PRI-342: removing a parent promotes all branches of its section', async () => {
  await setup([1, 2, 3, 2, 3, 1]);
  if (process.env.PROOF_DIR) await page.waitForTimeout(800);
  await page.keyboard.press('Backspace');
  assert.deepEqual(await levels(), [1, 2, 1, 2, 1]);
  if (process.env.PROOF_DIR) await page.waitForTimeout(1000);
});
test('an empty heading gets its own section id, so numbering and sidebar sections agree', async () => {
  await page.evaluate(() => {
    editor.commands.setContent({ type: 'doc', content: [
      { type: 'heading', attrs: { level: 1, 'data-toc-id': 'a' }, content: [{ type: 'text', text: 'One' }] },
      { type: 'heading', attrs: { level: 1 } },
      { type: 'heading', attrs: { level: 1, 'data-toc-id': 'b' } },
      { type: 'heading', attrs: { level: 1, 'data-toc-id': 'b' }, content: [{ type: 'text', text: 'Two' }] },
    ] });
  });
  const ids = await page.evaluate(() => editor.getJSON().content.filter(n => n.type === 'heading').map(n => n.attrs['data-toc-id']));
  assert.equal(ids[0], 'a');
  assert.equal(ids[3], 'b', 'a titled heading keeps its id when an empty one shares it');
  assert.ok(ids[1] && ids[2] && new Set(ids).size === 4, `unique ids: ${ids}`);
});

test('PRI-500: slash parent comes first, inserts an identified H2, and leaves the following body under it', async () => {
  await page.evaluate(() => {
    editor.commands.setContent('<h1>Root</h1><h2>Topic</h2><h3>Detail</h3><p>Before</p><p></p><p>Following</p>');
    let pos = 0;
    editor.state.doc.forEach((node, offset) => { if (node.type.name === 'paragraph' && !node.content.size) pos = offset + 1; });
    editor.commands.setTextSelection(pos); editor.view.focus();
  });
  await page.keyboard.type('/parent');
  assert.match(await page.getByRole('option').first().textContent(), /Parent section/);
  await page.keyboard.press('Enter');
  const state = await page.evaluate(() => {
    const heading = editor.state.selection.$from.parent;
    return { level: heading.attrs.level, id: heading.attrs['data-toc-id'], empty: heading.content.size === 0, nodes: editor.getJSON().content.map(n => [n.type, n.attrs?.level, n.content?.[0]?.text]) };
  });
  assert.equal(state.level, 2);
  assert.ok(state.id);
  assert.equal(state.empty, true);
  assert.deepEqual(state.nodes.map(n => n[0]), ['heading', 'heading', 'heading', 'paragraph', 'heading', 'paragraph']);
  assert.deepEqual(await levels(), [1, 2, 3, 2]);
});
