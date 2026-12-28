import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { chromium } from 'playwright';
import { browserHarness, installTestBridge } from './support/browser.mjs';
import { createPdfAnnotation } from '../src/lib/pdf-annotations.ts';
import { textPdfBytes } from './browser/pdf-text-selection-pdf.mjs';

test('PDF annotation badges, area actions and drawing tools stay inside narrow readers', async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  const doc = new Y.Doc();
  createPdfAnnotation(doc, { kind: 'comment', body: 'At the edge', color: 'pink',
    anchors: [{ page: 1, regions: [{ x: .85, y: 0, width: .15, height: .1 }] }] });
  const state = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  let browser;
  const failures = [];
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const [platform, width, dark] of [['Win32', 320, false], ['MacIntel', 344, true], ['iPhone', 320, true], ['iPad', 768, false]]) {
      const touch = platform.startsWith('i');
      const page = await browser.newPage({ viewport: { width, height: 860 }, userAgent: platform, hasTouch: touch });
      page.setDefaultNavigationTimeout(90000);
      await page.addInitScript(`Object.defineProperty(navigator, 'platform', { value: '${platform}' });
        (${installTestBridge.toString()})({ tauri: { invoke: async command => {
          if (command === 'document_path') return '/layout.pdf';
          if (command === 'load_annotations') return { state: ${JSON.stringify(state)}, revision: 0, generation: 'layout' };
          return [];
        } } });`);
      await page.route('**/layout.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
      await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-annotation-ui.html`);
      await page.evaluate(dark => { document.documentElement.classList.toggle('dark', dark); document.querySelector('#viewer').style.height = '630px'; }, dark);
      const viewer = page.locator('.pdf-viewer');
      const button = name => viewer.getByRole('button', { name, exact: true });
      const paper = viewer.locator('[data-pdf-page="1"]');
      await paper.locator('.textLayer span').first().waitFor();
      const issue = (condition, message) => { if (!condition) failures.push(`${platform} at ${width}px: ${message}`); };
      const contained = (outer, inner) => outer.x <= inner.x + 1 && outer.x + outer.width >= inner.x + inner.width - 1 &&
        outer.y <= inner.y + 1 && outer.y + outer.height >= inner.y + inner.height - 1;
      const bounds = await viewer.boundingBox();
      const pageBox = await paper.boundingBox();
      const marker = button('Edit PDF comment: At the edge');
      issue(contained(pageBox, await marker.boundingBox()), 'comment marker clipped by PDF page');
      issue(await viewer.locator('.pdf-reader-tools').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'toolbar overflow');
      const fill = await marker.evaluate(el => getComputedStyle(el.closest('[data-pdf-annotations]').firstElementChild).backgroundColor);
      issue(fill !== 'rgba(0, 0, 0, 0)', 'missing pink highlight fill');
      await button('Annotate area').click();
      await paper.getByLabel('Drag a region on this PDF page').waitFor();
      const x = Math.min(bounds.x + bounds.width, pageBox.x + pageBox.width) - 100, y = pageBox.y + 105;
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 55, y + 60, { steps: 4 }); await page.mouse.up();
      const menu = viewer.getByRole('group', { name: 'PDF area actions' });
      await menu.waitFor();
      issue(contained(bounds, await menu.boundingBox()), 'area menu outside reader');
      issue(contained(bounds, await button('Cancel area annotation').boundingBox()), 'cancel action clipped');
      await button('Cancel area annotation').click();
      if (!touch) {
        await button('Draw on PDF').click();
        await button('Find in PDF').click();
        const search = await viewer.getByRole('search').boundingBox();
        const palette = await viewer.getByRole('group', { name: 'PDF drawing tools' }).boundingBox();
        issue(palette.y >= search.y + search.height, 'drawing tools cover search');
        issue(contained(bounds, palette), 'drawing tools clipped');
      }
      await page.close();
    }
    assert.deepEqual(failures, []);
  } finally { await browser?.close(); await server.close(); }
});

test('Files starts one PDF read on press and shows it beside the list on Windows', async () => {
  const { createServer, webkit } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32' });
      Object.defineProperty(navigator, 'userAgent', { value: 'Win32' });
      window.reads = [];
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'modules') return [{ id: 'math', name: 'Math' }];
        if (command === 'list_documents') return ['one', 'two'].map(id => ({
          id, name: id + '.pdf', moduleId: 'math', moduleName: 'Math', kind: 'pdf',
          size: 100, available: true, pageCount: 2, contentId: id, createdAt: 0,
        }));
        if (command === 'document_path') {
          window.reads.push(args.id);
          return '/' + args.id + '.pdf';
        }
        return [];
      } } });
    });
    await page.route('**/two.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    const row = page.locator('[data-files-view]').getByRole('button', { name: /^two/ });
    await row.hover();
    assert.deepEqual(await page.evaluate(() => window.reads), []);
    await page.mouse.down();
    await page.waitForFunction(() => window.reads.length > 0);
    await page.mouse.up();
    await page.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: 'Page 1 first line' }).first().waitFor();
    assert.deepEqual(await page.evaluate(() => window.reads), ['two']);
    const list = await row.boundingBox();
    const preview = await page.getByRole('complementary', { name: 'File preview' }).boundingBox();
    assert.ok(preview.x >= list.x + list.width && preview.y < list.y, 'the preview is a side panel, not a pane under the list');
    await page.getByRole('separator', { name: 'Resize files panel' }).waitFor();
  } finally {
    await browser?.close();
    await server.close();
  }
});
