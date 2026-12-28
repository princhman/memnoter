import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { browserHarness, installTestBridge } from './support/browser.mjs';
import { formulaPage, inlineMathPdfBytes, mathPdfBytes, textPdfBytes, twoColumnPdfBytes } from './browser/pdf-text-selection-pdf.mjs';

test('PDF text selections quote only on demand, with per-page sources and reader lifecycle guards', async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1000, height: 1200 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    // The drag spans two pages, so both must be visible at once.
    await page.addInitScript(() => localStorage.setItem('pdf-view:text-pdf', JSON.stringify({ zoom: 1.25 })));
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; window.installTestBridge({ tauri: { invoke: async command => { if (command === 'get_content') return { state: [], updates: [], files: [] }; if (command === 'document_path') return '/text.pdf'; throw new Error(command); } } });`);
    await page.route('**/text.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-selection.html`);
    const viewer = page.locator('#viewer'), action = viewer.getByRole('button', { name: 'Quote text', exact: true });
    const first = viewer.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: 'Page 1 first line' });
    const second = viewer.locator('[data-pdf-page="2"] .textLayer span').filter({ hasText: 'Second line <plain>.' });
    await first.waitFor(); await second.waitFor();
    const draft = async () => JSON.parse(await page.locator('#text-draft').textContent());
    const clear = () => page.getByRole('button', { name: 'Clear quote', exact: true }).click();
    async function select(from = first, to = first) {
      await from.hover();
      const a = await from.boundingBox(), b = await to.boundingBox();
      await page.mouse.move(a.x + .5, a.y + a.height / 2); await page.mouse.down();
      await page.mouse.move(b.x + b.width - .5, b.y + b.height / 2, { steps: 20 }); await page.mouse.up();
      await action.waitFor();
    }
    await select();
    assert.equal(await draft(), null, 'selection alone must not stage');
    const nativeText = await page.evaluate(() => window.getSelection().toString());
    await page.evaluate(() => { window.copied = []; window.addEventListener('copy', event => window.copied.push(event), true); });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c');
    assert.deepEqual(await page.evaluate(() => window.copied.map(event => event.defaultPrevented)), [true]);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), nativeText);
    assert.equal(await draft(), null);
    // Normalize drag direction before asking the keyboard to shrink its end.
    await page.evaluate(() => {
      const selection = window.getSelection(), range = selection.getRangeAt(0);
      selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    });
    await page.keyboard.press('Shift+ArrowLeft'); await action.waitFor();
    await action.click();
    let quote = await draft();
    assert.equal(quote.kind, 'text'); assert.match(quote.id, /^[0-9a-f-]{36}$/);
    assert.equal(quote.parts.length, 1); assert.equal(quote.parts[0].text, 'Page 1 first lin');
    const stableId = quote.id;
    // Selecting again while either draft kind is pending must never overwrite it.
    const a = await first.boundingBox(); await page.mouse.move(a.x, a.y + a.height / 2); await page.mouse.down(); await page.mouse.move(a.x + a.width, a.y + a.height / 2); await page.mouse.up();
    assert.equal(await action.count(), 0); assert.equal((await draft()).id, stableId);
    await clear();
    await select(first, second); await action.click(); quote = await draft();
    assert.deepEqual(quote.parts.map(part => part.text), ['Page 1 first line\nSecond line <plain>.', 'Page 2 first line\nSecond line <plain>.']);
    assert.deepEqual(quote.parts.map(part => part.source.page), [1, 2]);
    assert.ok(quote.parts.every(part => part.source.documentId === 'text-pdf'));
    const region = quote.parts[0].source.region;
    assert.ok(Math.abs(region.x - .1) < .005); assert.ok(region.height > .1 && region.height < .14);
    assert.equal(await viewer.locator('.textLayer plain').count(), 0);
    await clear();
    await viewer.getByRole('button', { name: /^Zoom in/ }).click();
    await viewer.locator('.overflow-auto').evaluate(element => { element.scrollTop = 0; });
    await first.waitFor();
    await select(); await action.click(); quote = await draft();
    assert.ok(Math.abs(quote.parts[0].source.region.x - region.x) < .005);
    assert.equal(quote.parts[0].text, 'Page 1 first line'); await clear();
    await select(); await page.keyboard.press('Escape'); await action.waitFor({ state: 'detached' });
    await select(); await viewer.getByRole('button', { name: 'Quote region', exact: true }).click();
    assert.equal(await action.count(), 0); assert.equal(await draft(), null);
    await viewer.getByRole('button', { name: 'Exit selection', exact: true }).click();
    await page.locator('#outside').evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); });
    await page.waitForTimeout(50); assert.equal(await action.count(), 0);
    await select();
    await viewer.evaluate(element => { element.style.height = '700px'; });
    await action.waitFor({ state: 'detached' }); assert.equal(await draft(), null);
    await select();
    const gesture = type => viewer.locator('.overflow-auto').evaluate((element, type) => {
      const event = new Event(type, { cancelable: true }); Object.defineProperty(event, 'scale', { value: 1 }); element.dispatchEvent(event);
    }, type);
    await gesture('gesturestart');
    await action.waitFor({ state: 'detached' }); assert.equal(await draft(), null);
    await gesture('gestureend');
    await page.waitForTimeout(250);
    await viewer.locator('.overflow-auto').evaluate(element => { element.scrollTop = 0; });
    await select();
    await page.getByRole('button', { name: 'Stage image', exact: true }).click();
    await action.waitFor({ state: 'detached' });
    assert.equal((await draft()).kind, 'image');
    await clear();
    await page.evaluate(async () => {
      const { pdfQuoteStore } = await import('/src/lib/pending-pdf-quote.ts');
      pdfQuoteStore('other').setState(() => ({ id: 'elsewhere', moduleId: 'other', kind: 'text', status: 'draft', parts: [] }));
    });
    await select(); await action.click();
    assert.equal((await draft()).kind, 'text');
    assert.equal(await page.evaluate(async () => (await import('/src/lib/pending-pdf-quote.ts')).pdfQuoteStore('other').state.id), 'elsewhere');
    await clear();
    await select();
    await page.getByRole('button', { name: 'Replace document', exact: true }).click();
    await action.waitFor({ state: 'detached' }); assert.equal(await draft(), null);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});

test('PDF text menu stays in view on a zoomed PDF panned to the right', async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 300, height: 800 } });
    await page.addInitScript(() => localStorage.setItem('pdf-view:pan', JSON.stringify({ zoom: 1 })));
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async command => {
      if (command === 'list_documents') return [{ kind: 'pdf', id: 'pan', moduleId: 'note', name: 'Reading.pdf', size: 1000, pageCount: 3, available: true }];
      if (command === 'document_path') return '/reading.pdf';
      if (command === 'load_annotations') return { state: null, revision: 0, generation: 'pan-test' };
      return [];
    } } });`);
    await page.route('**/reading.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/pan`);
    const first = page.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: 'Page 1 first line' });
    await first.waitFor();
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    for (let step = 0; step < 15; step++) await zoomIn.click();
    await page.getByLabel('Zoom level').filter({ hasText: '250%' }).waitFor();
    const viewport = page.locator('.pdf-viewport');
    await page.waitForFunction(() => { const v = document.querySelector('.pdf-viewport'); return v.scrollWidth > v.clientWidth + 100; });
    // Pan right so the first line's end sits near the viewport's right edge.
    await viewport.evaluate((element, span) => {
      span.scrollIntoView({ block: 'center', inline: 'nearest' });
      const line = span.getBoundingClientRect(), view = element.getBoundingClientRect();
      element.scrollLeft += line.right - (view.right - 30);
    }, await first.elementHandle());
    const view = await viewport.boundingBox();
    const box = await first.boundingBox();
    assert.ok(box.x + box.width > view.x + 40 && box.x + box.width < view.x + view.width, 'the line must end in view');
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width - 1, y);
    await page.mouse.down();
    await page.mouse.move(Math.max(box.x + 1, view.x + 10), y, { steps: 12 });
    await page.mouse.up();
    const menu = page.getByRole('button', { name: 'Quote text', exact: true });
    await menu.waitFor();
    const menuBox = await menu.boundingBox();
    assert.ok(menuBox.x >= view.x && menuBox.x + menuBox.width <= view.x + view.width, `menu at ${menuBox.x} must be inside the viewport ${view.x}..${view.x + view.width}`);
    await page.close();
  } finally { await browser?.close(); await server.close(); }
});

test('PDF text menu stays anchored during selection and scrolling', async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    // The drag spans two pages, so both must be visible at once.
    await page.addInitScript(() => localStorage.setItem('pdf-view:drag', JSON.stringify({ zoom: 1.375 })));
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async command => {
      if (command === 'list_documents') return [{ kind: 'pdf', id: 'drag', moduleId: 'note', name: 'Reading.pdf', size: 1000, pageCount: 3, available: true }];
      if (command === 'document_path') return '/reading.pdf';
      if (command === 'load_annotations') return { state: null, revision: 0, generation: 'reading-test' };
      return [];
    } } });`);
    await page.route('**/reading.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/drag`);
    const first = page.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: 'Page 1 first line' });
    await first.waitFor();
    const box = await first.boundingBox();
    const y = box.y + box.height / 2;
    const menu = page.getByRole('button', { name: 'Quote text', exact: true });
    const pause = process.env.PROOF_DIR ? 850 : 70;
    await page.mouse.move(box.x + box.width - 1, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .65, y, { steps: 12 });
    await menu.waitFor();
    const position = await menu.boundingBox();
    await page.waitForTimeout(pause);
    await page.mouse.move(box.x + 1, y, { steps: 25 });
    await page.waitForTimeout(pause);
    assert.deepEqual(await menu.boundingBox(), position);
    await page.mouse.up();
    await page.waitForTimeout(pause);
    assert.deepEqual(await menu.boundingBox(), position);
    assert.match(await page.evaluate(() => window.getSelection().toString()), /Page 1 first line/);
    const viewport = page.locator('.pdf-viewport');
    const watchScroll = () => viewport.evaluate(element => {
      const menu = element.ownerDocument.querySelector('[aria-label="PDF text actions"]');
      const anchor = menu.getBoundingClientRect().top + element.scrollTop;
      const offsets = [];
      const sample = () => offsets.push(menu.getBoundingClientRect().top + element.scrollTop - anchor);
      element.addEventListener('scroll', sample);
      window.stopWatchingPdfScroll = () => {
        element.removeEventListener('scroll', sample);
        return offsets;
      };
    });
    const assertScroll = async () => {
      const offsets = await page.evaluate(() => window.stopWatchingPdfScroll());
      assert.ok(offsets.length > 0, 'the gesture must scroll the PDF');
      assert.ok(offsets.every(offset => Math.abs(offset) < 1), 'the menu must move with the PDF on every scroll: ' + offsets.join(', '));
    };
    const nextLine = page.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: 'Second line' });
    const nextLineBox = await nextLine.boundingBox();
    const lineY = nextLineBox.y + nextLineBox.height / 2;
    await page.mouse.move(nextLineBox.x + 1, lineY);
    await page.mouse.down();
    await page.mouse.move(nextLineBox.x + nextLineBox.width - 1, lineY, { steps: 20 });
    await page.mouse.up();
    await menu.waitFor();
    await page.waitForTimeout(pause);
    await watchScroll();
    for (let step = 0; step < 3; step++) {
      await page.mouse.wheel(0, 12);
      await page.waitForTimeout(pause);
    }
    await assertScroll();

    const secondPage = page.locator('[data-pdf-page="2"] .textLayer span').filter({ hasText: 'Page 2 first line' });
    await secondPage.waitFor();
    const secondBox = await secondPage.boundingBox();
    const secondY = secondBox.y + secondBox.height / 2;
    await page.mouse.move(secondBox.x + 1, secondY);
    await page.mouse.down();
    await page.mouse.move(secondBox.x + secondBox.width - 1, secondY, { steps: 16 });
    await menu.waitFor();
    await page.waitForTimeout(pause);
    await watchScroll();
    const beforeDragScroll = await viewport.evaluate(element => element.scrollTop);
    const viewportBox = await viewport.boundingBox();
    await page.mouse.move(secondBox.x + secondBox.width - 1, viewportBox.y + viewportBox.height + 2, { steps: 25 });
    await page.waitForFunction(before => document.querySelector('.pdf-viewport').scrollTop > before.top + before.distance, { top: beforeDragScroll, distance: process.env.PROOF_DIR ? 100 : 30 }, { timeout: 3000 });
    await page.mouse.up();
    await assertScroll();
    if (process.env.PROOF_DIR) await page.waitForTimeout(900);
    await page.close();
  } finally { await browser?.close(); await server.close(); }
});

// A PDF opens at the pane's width, so this 10 pt text is drawn at exactly 30 device pixels:
// the size at which PDF.js once measured a font's first text three times too wide.
for (const [name, engine] of [['Chromium', chromium], ['WebKit', webkit]]) for (const [width, zoom, scale] of [[1200, '300%', 1], [600, '150%', 2]]) test(`a PDF drag stays in its column and quotes, highlights and copies it as a paragraph (${name}, ${zoom} at ${scale}x)`, async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch();
    const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('pdf-view:text-pdf', JSON.stringify({ zoom: 2 })));
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async command => {
      if (command === 'get_content') return { state: [], updates: [], files: [] };
      if (command === 'document_path') return '/columns.pdf';
      throw new Error(command);
    } } });`);
    await page.route('**/columns.pdf', route => route.fulfill({ contentType: 'application/pdf', body: twoColumnPdfBytes() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-selection.html`);
    const viewer = page.locator('#viewer');
    const line = text => viewer.locator('.textLayer span').filter({ hasText: text });
    await line('The left column').waitFor();
    assert.equal(await viewer.getByLabel('Zoom level').textContent(), zoom);
    const start = await line('The left column').boundingBox(), end = await line('line and closes').boundingBox();
    await page.mouse.move(start.x + 1, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width + 4, end.y + end.height / 2, { steps: 20 });
    await page.mouse.up();
    const quote = viewer.getByRole('button', { name: 'Quote text', exact: true });
    await quote.waitFor();
    const expected = 'The left column opens with a sentence that wraps and hyphenates before it ends here. It then goes on for one more line and closes the paragraph.';
    const copied = await page.evaluate(() => {
      const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(event);
      return event.clipboardData.getData('text/plain');
    });
    assert.equal(copied, expected);
    const outline = await viewer.locator('.textglide-fill path').evaluate(path => path.getBoundingClientRect().toJSON());
    const right = await line('The right column').boundingBox();
    assert.ok(outline.right < right.x, 'the outline must not reach the right column');
    const regions = await page.evaluate(async () => {
      const { readPdfTextSelection } = await import('/src/lib/pdf-text-selection.ts');
      return readPdfTextSelection(document.querySelector('.pdf-viewer'), { id: 'text-pdf', name: 'Columns' }).anchors[0].regions;
    });
    assert.ok(regions.every(region => region.x + region.width < .55), 'a highlight must cover only the left column');
    await quote.click();
    const draft = JSON.parse(await page.locator('#text-draft').textContent());
    assert.deepEqual(draft.parts.map(part => part.text), [expected]);
    const { region } = draft.parts[0].source;
    assert.ok(region.x > .09 && region.x + region.width < .55);
  } finally { await browser?.close(); await server.close(); }
});

test('quoted lines with inline maths keep their words in order', async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('pdf-view:text-pdf', JSON.stringify({ zoom: 2 })));
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async command => {
      if (command === 'get_content') return { state: [], updates: [], files: [] };
      if (command === 'document_path') return '/maths.pdf';
      throw new Error(command);
    } } });`);
    await page.route('**/maths.pdf', route => route.fulfill({ contentType: 'application/pdf', body: inlineMathPdfBytes() }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-selection.html`);
    const first = page.locator('#viewer .textLayer span').filter({ hasText: 'A candidate' });
    await first.waitFor();
    await first.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.getByRole('button', { name: 'Quote text', exact: true }).click();
    const draft = JSON.parse(await page.locator('#text-draft').textContent());
    assert.equal(draft.parts[0].text, 'A candidate vertical gutter between [m] splits a region whenever its width exceeds max and both parts are wide.');
  } finally { await browser?.close(); await server.close(); }
});

for (const [name, engine] of [['Chromium', chromium], ['WebKit', webkit]]) test(`selected formulas are quoted and copied as TeX (${name})`, async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('pdf-view:text-pdf', JSON.stringify({ zoom: 2 })));
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async command => {
      if (command === 'get_content') return { state: [], updates: [], files: [] };
      if (command === 'document_path') return '/formula.pdf';
      throw new Error(command);
    } } });`);
    await page.route('**/formula.pdf', route => route.fulfill({ contentType: 'application/pdf', body: mathPdfBytes(formulaPage) }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-selection.html`);
    const first = page.locator('#viewer .textLayer span').filter({ hasText: 'We divide' });
    await first.waitFor();
    await first.click();
    await page.keyboard.press('ControlOrMeta+a');
    const quote = page.getByRole('button', { name: 'Quote text', exact: true });
    await quote.waitFor();
    const copy = () => page.evaluate(() => {
      const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(event);
      return event.clipboardData.getData('text/plain');
    });
    let copied = '';
    for (let tries = 0; tries < 50 && !copied.includes('$'); tries++) { copied = await copy(); await page.waitForTimeout(50); }
    assert.equal(copied, 'We divide every score in the table by the root of $d_{k}$ as follows:\n\n$$\ns=\\frac{QK^{T}}{\\sqrt{d_{k}}}\n$$\n\nThe rest of this paragraph is set in ordinary words again.');
    await quote.click();
    await page.waitForFunction(() => document.querySelector('#text-draft').textContent !== 'null');
    const draft = JSON.parse(await page.locator('#text-draft').textContent());
    assert.deepEqual(draft.parts[0].content, [
      ['We divide every score in the table by the root of ', { tex: 'd_{k}', display: false }, ' as follows:'],
      [{ tex: 's=\\frac{QK^{T}}{\\sqrt{d_{k}}}', display: true }],
      ['The rest of this paragraph is set in ordinary words again.'],
    ]);
  } finally { await browser?.close(); await server.close(); }
});
