import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { devices } from 'playwright';
import { browserHarness } from './support/browser.mjs';
import { SyncTexMap } from '../src/lib/latex/synctex.ts';

const fixture = name => readFile(new URL(`./fixtures/latex/${name}`, import.meta.url));

test('SyncTeX maps distinct project paths to PDF points and rejects files outside the project', () => {
  const text = 'SyncTeX Version:1\nInput:1:/project/a/part.tex\nInput:2:/project/b/part.tex\nInput:3:/etc/passwd\nInput:4:/project/../a/part.tex\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\n{2\n(1,7:6578176,13156352:3289088,657817,0\n(2,9:6578176,19734528:3289088,657817,0\n(3,1:0,0:1,1,0\n(4,1:0,0:1,1,0\n}2';
  const map = SyncTexMap.parse(text, ['a/part.tex', 'b/part.tex']);
  const a = map.forward('a/part.tex', 7);
  assert.equal(a.page, 2);
  assert.ok(Math.abs(a.rect[0] - 100) < 0.001 && Math.abs(a.rect[1] - 190) < 0.001);
  assert.deepEqual(map.inverse(2, 110, 195), { file: 'a/part.tex', line: 7 });
  assert.equal(map.inverse(2, 110, 295).file, 'b/part.tex');
  assert.equal(map.forward('/etc/passwd', 1), null);
  // Boxes from /etc/passwd and /project/../a/part.tex at the origin are not candidates.
  assert.deepEqual(map.inverse(2, 0, 0), { file: 'a/part.tex', line: 7 });
  assert.equal(map.inverse(2, Number.NaN, 0), null);
  assert.throws(() => SyncTexMap.parse('SyncTeX Version:2\n', []));
});

test('SyncTeX from the in-browser engine navigates both ways across included files', async () => {
  // Siglum 0.2.2 records the main file as /main.tex and inputs as //./path.
  const map = SyncTexMap.parse(String(await fixture('siglum-sync.synctex')), ['main.tex', 'chapters/two.tex']);
  for (const [file, line, page] of [['main.tex', 4, 1], ['chapters/two.tex', 3, 2], ['chapters/two.tex', 5, 2]]) {
    const point = map.forward(file, line);
    assert.equal(point.page, page, `${file}:${line}`);
    const [x, y, width, height] = point.rect;
    assert.deepEqual(map.inverse(point.page, x + width / 2, y + height / 2), { file, line });
  }
  // A line with no typeset box goes to the nearest one, preferring the line before.
  assert.equal(map.forward('chapters/two.tex', 2).page, 2);
  assert.equal(map.forward('main.tex', 6).page, map.forward('main.tex', 5).page);
});

test('SyncTeX answers like the desktop map on the 15-page pdfTeX sample', async () => {
  let text = gunzipSync(await fixture('main.synctex.gz')).toString();
  const source = text.split('\n').find(line => line.startsWith('Input:1:')).slice('Input:1:'.length);
  text = text.replaceAll(source.slice(0, source.lastIndexOf('/') + 1), '/project/');
  const map = SyncTexMap.parse(text, ['main.tex', 'chapter.tex']);
  const point = map.forward('main.tex', 17);
  assert.equal(point.page, 1);
  assert.deepEqual(map.inverse(point.page, point.rect[0] + 1, point.rect[1] + 1), { file: 'main.tex', line: 17 });
  const chapter = map.forward('chapter.tex', 5);
  assert.ok(chapter.page >= 9);
  assert.equal(map.inverse(chapter.page, chapter.rect[0] + 1, chapter.rect[1] + 1).file, 'chapter.tex');
});

test('iPhone shows the current line in the PDF and a double tap on the PDF opens its source', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({logLevel:'error'});
  let browser;
  try {
    await server.listen();
    browser = await harness.webkit.launch();
    const page = await browser.newPage({...devices['iPhone 15']});
    const errors = []; page.on('pageerror', error => errors.push(error));
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/latex-sync.html`);
    await page.locator('[data-pdf-page="2"]').waitFor({state:'attached'});
    const source = page.getByRole('region', {name:'LaTeX source'}), pdf = page.getByRole('region', {name:'Compiled PDF'});
    assert.equal(await pdf.isVisible(), false, 'a phone starts on the source alone');

    // Forward: the View menu holds the touch route that desktop gives Cmd-click.
    await page.locator('.cm-line').filter({hasText:'First paragraph'}).tap();
    await page.waitForFunction(() => document.querySelector('.cm-activeLine')?.textContent?.includes('First paragraph'));
    await page.getByRole('button', {name:'View'}).tap();
    await page.getByRole('menuitem', {name:'Show in PDF'}).tap();
    const highlight = page.locator('[data-pdf-page="1"] .ring-primary');
    await highlight.waitFor();
    assert.equal(await source.isVisible(), false);
    const [pageBox, box] = await Promise.all([page.locator('[data-pdf-page="1"]').boundingBox(), highlight.boundingBox()]);
    const expected = await page.evaluate(() => window.latexSync.compiler.forward('main.tex', 4));
    // The engine's article is A4 (595.28 by 841.89 points).
    assert.ok(Math.abs((box.y - pageBox.y) / pageBox.height - expected.rect[1] / 841.89) < 0.005 && Math.abs((box.x - pageBox.x) / pageBox.width - expected.rect[0] / 595.28) < 0.005, JSON.stringify({box, pageBox, expected}));
    assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height, 'the highlighted line is scrolled into view');

    // Inverse: a double tap on the chapter's text opens chapters/two.tex at that line.
    const target = await page.evaluate(() => window.latexSync.compiler.forward('chapters/two.tex', 3));
    const second = page.locator('[data-pdf-page="2"]');
    await second.scrollIntoViewIfNeeded();
    const bounds = await second.boundingBox(), scale = bounds.width / 595.28;
    const x = bounds.x + (target.rect[0] + target.rect[2] / 2) * scale, y = bounds.y + (target.rect[1] + target.rect[3] / 2) * scale;
    await page.touchscreen.tap(x, y); await page.touchscreen.tap(x, y);
    await source.waitFor();
    await page.waitForFunction(() => document.querySelector('.cm-activeLine')?.textContent === 'Text from the chapter file on page two.');
    assert.equal(await pdf.isVisible(), false);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});
