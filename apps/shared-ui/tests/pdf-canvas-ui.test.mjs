import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { chromium, webkit } from 'playwright';
import * as Y from 'yjs';
import { browserHarness, installTestBridge } from './support/browser.mjs';
import { zoomPdfOut } from './support/pdf-view.mjs';
import { textPdfBytes } from './browser/pdf-text-selection-pdf.mjs';
import { readPdfCanvasMarks, createPdfCanvasMark, updatePdfTextBox } from '../src/lib/pdf-canvas-marks.ts';

const { createServer } = browserHarness(import.meta.url);
// One server for the whole file: every test still gets its own browser and
// storage, but the app's modules are compiled once.
let server;
before(async () => {
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
});

test('PDF workspace draws across page edges, edits boxes, pans, and reopens without losing marks', async () => {
  let browser;
  const disk = new Y.Doc();
  let saves = 0;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.exposeFunction('annotationBackend', (command, args) => {
      if (command === 'save_annotation_update') { Y.applyUpdate(disk, new Uint8Array(args.bytes)); saves++; }
      return { state: Array.from(Y.encodeStateAsUpdate(disk)), revision: saves, generation: 'test' };
    });
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async (command, args) => {
      if (command === 'modules') return [{ id: 'note', name: 'Research' }];
      if (command === 'add_update') return { id: 1, bytes: args.bytes };
      if (command === 'list_documents') return [{ id: 'workspace', moduleId: 'note', moduleName: 'Research', name: 'Reading.pdf', size: 2000, pageCount: 3, createdAt: 0, available: true, kind: 'pdf' }];
      if (command === 'document_path') return '/reading.pdf';
      if (command === 'load_annotations' || command === 'save_annotation_update') return window.annotationBackend(command, args);
      if (command === 'get_content') return { state: [], updates: [], files: [] };
      return [];
    } } });`);
    await page.route('**/reading.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
    const url = `http://localhost:${server.httpServer.address().port}/files/workspace`;
    await page.goto(url);
    await page.locator('[data-pdf-page="1"] .textLayer span').first().waitFor();
    const button = name => page.getByRole('button', { name, exact: true });
    // Writing space beside the page needs a page narrower than the pane.
    await zoomPdfOut(page);
    await button('Draw on PDF').click();
    await button('Colour and thickness').click();
    await button('Red').click();
    const slider = page.getByRole('slider', { name: 'Stroke width' });
    assert.equal(await slider.inputValue(), '2.5');
    await slider.press('ArrowRight');
    await slider.press('Escape');
    const box = await page.locator('[data-pdf-page="1"]').boundingBox();
    await page.mouse.move(box.x + box.width - 50, box.y + 190); await page.mouse.down();
    await page.mouse.move(box.x + box.width * 1.55, box.y + 280, { steps: 25 });
    assert.equal(saves, 0, 'pointer moves must not persist partial strokes');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(saves, 1, 'one update per finished stroke');
    const ink = readPdfCanvasMarks(disk)[0];
    assert.equal(ink.kind, 'ink');
    assert.equal(ink.color, '#D32F40');
    assert.ok(Math.abs(ink.width * box.width - 3) < 0.02);
    assert.ok(ink.points[0].x < 1);
    assert.equal(ink.points.at(-1).x, 1.5);
    await button('Eraser').click();
    await page.mouse.click(box.x + box.width - 50, box.y + 190);
    const count = async expected => {
      await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
      assert.equal(readPdfCanvasMarks(disk).length, expected);
    };
    await count(0);
    await page.keyboard.press('Control+z');
    await count(1);
    await page.keyboard.press('Control+z');
    await count(0);
    await page.keyboard.press('Control+Shift+z');
    await count(1);
    await page.keyboard.press('Control+Shift+z');
    await count(0);
    await button('Undo').click();
    await count(1);
    await button('Undo').click();
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(readPdfCanvasMarks(disk).length, 0);
    await button('Redo').click();
    await button('Text box').click();
    await page.mouse.click(box.x + box.width + 25, box.y + 270);
    const text = page.getByRole('textbox', { name: 'PDF text box' });
    await text.pressSequentially('Outside the page');
    await text.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="PDF text box"]').value !== 'Outside the page');
    assert.equal(readPdfCanvasMarks(disk).filter(mark => mark.kind === 'text').length, 1, 'typing undo leaves the box in place');
    await text.fill('Outside the page');
    await button('Undo').click();
    await count(1);
    await button('Redo').click();
    await text.waitFor();
    assert.equal(await text.inputValue(), 'Outside the page');
    await button('Delete text box').scrollIntoViewIfNeeded();
    const handle = await button('Move text box').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 30, handle.y + handle.height / 2 + 10, { steps: 5 }); await page.mouse.up();
    const moved = await button('Move text box').boundingBox();
    assert.ok(Math.abs(moved.x - handle.x - 30) < 1, JSON.stringify({ box, handle, moved }));
    await button('Undo').click();
    // The viewer moves the box a render after the click.
    const boxAt = target => page.waitForFunction(({ x, y }) => {
      const at = document.querySelector('button[aria-label="Move text box"]')?.getBoundingClientRect();
      return at && Math.abs(at.x - x) < 1 && (y === undefined || Math.abs(at.y - y) < 1);
    }, target, { timeout: 5000 });
    await boxAt(handle);
    assert.equal(await text.inputValue(), 'Outside the page');
    await button('Redo').click();
    await boxAt({ x: moved.x });
    await button('Pan PDF').click();
    await page.mouse.move(box.x + 180, box.y + 90); await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 90, { steps: 15 }); await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    const expected = readPdfCanvasMarks(disk);
    assert.equal(expected.length, 2);
    assert.equal(expected.find(mark => mark.kind === 'text').body, 'Outside the page');
    assert.ok(expected.find(mark => mark.kind === 'text').x > 1.1);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await page.goto(url);
    await text.waitFor();
    assert.equal(await text.inputValue(), 'Outside the page');
    assert.deepEqual(readPdfCanvasMarks(disk), expected);
    await zoomPdfOut(page);
    const percent = parseInt(await page.getByLabel('Zoom level').textContent(), 10);
    await button('Zoom in').click();
    await page.getByLabel('Zoom level').filter({ hasText: `${percent + 10}%` }).waitFor();
    assert.deepEqual(readPdfCanvasMarks(disk), expected);
    await button('Text box').click();
    await button('Delete text box').click();
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(readPdfCanvasMarks(disk).length, 1);
    await button('Draw on PDF').click();
    await button('Eraser').click();
    const currentPage = await page.locator('[data-pdf-page="1"]').boundingBox();
    const firstInk = readPdfCanvasMarks(disk)[0];
    const middle = firstInk.points[Math.floor(firstInk.points.length / 2)];
    await page.mouse.click(currentPage.x + middle.x * currentPage.width, currentPage.y + middle.y * currentPage.height);
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(readPdfCanvasMarks(disk).length, 0, 'eraser removes the whole intersected stroke');
    await button('Open beside note').click();
    const editor = page.locator('.tiptap[contenteditable=true]');
    await editor.click();
    await editor.pressSequentially('Keep note undo');
    await editor.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await page.waitForFunction(() => !document.querySelector('.tiptap').textContent.includes('Keep note undo'));
    assert.equal(readPdfCanvasMarks(disk).length, 0, 'note undo does not change PDF marks');

  } finally { await browser?.close(); disk.destroy(); }
});

async function regression(run, ios = false, engine = chromium) {
  let remoteBody;
  let browser;
  const disk = new Y.Doc();
  let saves = 0;
  try {
    browser = await engine.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...(ios ? { hasTouch: true, userAgent: typeof ios === 'string' ? ios : 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' } : {}) });
    await page.exposeFunction('annotationBackend', (command, args) => {
      if (command === 'save_annotation_update') { Y.applyUpdate(disk, new Uint8Array(args.bytes)); saves++; if (remoteBody) { updatePdfTextBox(disk, readPdfCanvasMarks(disk).find(mark => mark.kind === 'text').id, { body: remoteBody }); remoteBody = undefined; } }
      return { state: Array.from(Y.encodeStateAsUpdate(disk)), revision: saves, generation: 'test' };
    });
    await page.addInitScript(`(${installTestBridge.toString()})({ tauri: { invoke: async (command, args) => {
      if (command === 'modules') return [{ id: 'note', name: 'Research' }];
      if (command === 'add_update') return { id: 1, bytes: args.bytes };
      if (command === 'list_documents') return [{ id: 'workspace', moduleId: 'note', moduleName: 'Research', name: 'Reading.pdf', size: 2000, pageCount: 3, createdAt: 0, available: true, kind: 'pdf' }];
      if (command === 'document_path') return '/reading.pdf';
      if (command === 'load_annotations' || command === 'save_annotation_update') return window.annotationBackend(command, args);
      if (command === 'get_content') return { state: [], updates: [], files: [] };
      return [];
    } } });`);
    await page.route('**/reading.pdf', route => route.fulfill({ contentType: 'application/pdf', body: textPdfBytes() }));
    const url = `http://localhost:${server.httpServer.address().port}/files/workspace`;
    await page.goto(url);
    await page.locator('[data-pdf-page="1"] .textLayer span').first().waitFor();
    await run({ page, disk, url, remote: body => { remoteBody = body; } });
  } finally { await browser?.close(); disk.destroy(); }
}
for (const engineName of ['webkit', 'chromium']) test(`Desktop PDF stops at half-page margins and keeps wider annotations reachable (${engineName})`, async () => {
  const engine = engineName === 'webkit' ? browserHarness(import.meta.url).webkit : chromium;
  await regression(async ({ page, disk }) => {
    const viewport = page.locator('.pdf-viewport');
    const bounds = () => viewport.evaluate(el => {
      const sheet = el.querySelector('[data-pdf-page="1"]');
      el.scrollLeft = 0;
      const left = sheet.getBoundingClientRect().left - el.getBoundingClientRect().left;
      el.scrollLeft = 10000;
      const paper = sheet.getBoundingClientRect();
      return { pan: el.scrollLeft, width: paper.width, left, right: el.getBoundingClientRect().left + el.clientWidth - paper.right };
    });
    const out = page.getByRole('button', { name: 'Zoom out', exact: true });
    const assertFit = async () => {
      await page.waitForFunction(() => {
        const el = document.querySelector('.pdf-viewport');
        return Math.abs(el.clientWidth - 2 * el.querySelector('[data-pdf-page]').getBoundingClientRect().width) < 1;
      }, null, { timeout: 5000 });
      const fit = await bounds();
      assert.equal(fit.pan, 0);
      assert.ok(Math.abs(fit.left - fit.width / 2) <= 1 && Math.abs(fit.right - fit.width / 2) <= 1, JSON.stringify(fit));
      assert.ok(await out.isDisabled());
    };
    for (let i = 0; i < 20 && await out.isEnabled(); i++) await out.click();
    await assertFit();
    await page.setViewportSize({ width: 540, height: 800 });
    await page.waitForFunction(() => !document.querySelector('button[aria-label="Zoom out"]').disabled);
    for (let i = 0; i < 15 && await out.isEnabled(); i++) {
      const narrow = await bounds();
      assert.ok(narrow.pan > 0 && Math.abs(narrow.left - narrow.width / 2) <= 1 && Math.abs(narrow.right - narrow.width / 2) <= 1, JSON.stringify(narrow));
      await out.click();
    }
    await assertFit();
    await viewport.evaluate(el => el.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 500, bubbles: true, cancelable: true })));
    await page.waitForTimeout(350);
    await assertFit();
    await page.setViewportSize({ width: 1280, height: 800 });
    await assertFit();
    createPdfCanvasMark(disk, { kind: 'text', page: 1, color: '#9333ea', x: 1.1, y: .2, body: 'Outside' });
    await page.reload();
    const text = page.getByRole('textbox', { name: 'PDF text box' });
    await text.waitFor();
    assert.ok((await bounds()).pan > 0);
    assert.ok(await text.evaluate(el => el.getBoundingClientRect().right <= el.closest('.pdf-viewport').getBoundingClientRect().right));
  }, false, engine);
});
for (const [platform, ios, name] of [
  ['desktop', false, 'PDF opens at the full pane width even with a saved zoom'],
  ['iPad', true, 'PDF fits the pane only without saved zoom'],
  ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'PDF fits the pane only without saved zoom'],
]) {
  test(`${name} (${platform})`, async () => {
    await regression(async ({page, url}) => {
      // Unmount the viewer without starting a second Files router while
      // seeding localStorage for the next open.
      const setup = new URL('/pdf-view-setup', url).href;
      await page.route(setup, route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
      await page.goto(setup);
      await page.setViewportSize({ width: 560, height: 800 });
      await page.evaluate(() => localStorage.setItem('pdf-view:workspace', JSON.stringify({page: 2})));
      await page.goto(url);
      const sheet = page.locator('[data-pdf-page="2"]');
      await sheet.waitFor();
      const edges = await sheet.evaluate(el => {
        const host = el.closest('.pdf-viewport');
        return [el.getBoundingClientRect().left - host.getBoundingClientRect().left, el.getBoundingClientRect().width - host.clientWidth];
      });
      assert.ok(edges.every(value => Math.abs(value) < 1), JSON.stringify(edges));
      await page.goto(setup);
      await page.evaluate(() => localStorage.setItem('pdf-view:workspace', JSON.stringify({page: 2, zoom: 1})));
      await page.goto(url);
      await sheet.waitFor();
      assert.equal((await sheet.boundingBox()).width, ios ? 400 : 560);
    }, ios, browserHarness(import.meta.url).webkit);
  });
}
test('iPhone marks do not enlarge the PDF scroll width', async () => {
  await regression(async ({ page, disk }) => {
    const width = () => page.locator('.pdf-viewport').evaluate(el => el.scrollWidth);
    const original = await page.locator('.pdf-viewport').evaluate(el => Math.max(el.clientWidth, 400));
    assert.equal(await width(), original);
    createPdfCanvasMark(disk, { kind: 'text', page: 1, color: '#9333ea', x: 2, y: .2, body: 'Outside' });
    createPdfCanvasMark(disk, { kind: 'ink', page: 1, color: '#9333ea', width: .004, points: [{ x: .9, y: .2 }, { x: 3, y: .4 }] });
    await page.reload(); await page.getByRole('textbox', { name: 'PDF text box' }).waitFor();
    assert.equal(await width(), original);
  }, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
});
test('iPhone wraps a box widened past the page edge', async () => {
  await regression(async ({ page, disk }) => {
    createPdfCanvasMark(disk, { kind: 'text', page: 1, color: '#9333ea', x: .1, y: .2, width: 1.6, body: 'Widened on a desktop '.repeat(12) });
    await page.reload();
    const box = page.getByRole('textbox', { name: 'PDF text box' }); await box.waitFor();
    const edges = await box.evaluate(el => [el.getBoundingClientRect().right, el.closest('[data-pdf-page]').getBoundingClientRect().right]);
    assert.ok(edges[0] <= edges[1] + 1, JSON.stringify(edges));
  }, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
});
test('PDF reopen restores a vertical fraction across zoom and viewport changes', async () => {
  await regression(async ({ page, url }) => {
    await page.locator('.pdf-viewport').evaluate(el => { el.scrollTop = el.querySelector('[data-pdf-page="2"]').offsetTop + 80; });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('pdf-view:workspace')).vertical > 0, null, { timeout: 3000 });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pdf-view:workspace')));
    // Unmount the viewer before editing its saved state so a resize cannot
    // persist the live zoom over the next open's test setup.
    await page.goto(new URL('/files', url).href);
    await page.setViewportSize({ width: 1100, height: 650 });
    await page.evaluate(() => { const state = JSON.parse(localStorage.getItem('pdf-view:workspace')); state.zoom = 1.5; localStorage.setItem('pdf-view:workspace', JSON.stringify(state)); });
    await page.goto(url);
    // On the computer the page fits the pane again instead of the saved 150%.
    await page.waitForFunction(() => {
      const sheet = document.querySelector('[data-pdf-page="2"]'), pane = document.querySelector('.pdf-viewport');
      return sheet && Math.abs(sheet.getBoundingClientRect().width - pane.clientWidth) < 1;
    });
    await page.waitForFunction(() => document.querySelector('.pdf-viewport')?.scrollTop > 600);
    const fraction = await page.locator('.pdf-viewport').evaluate(el => { const p = el.querySelector('[data-pdf-page="2"]'); return (el.scrollTop - p.offsetTop) / p.offsetHeight; });
    assert.ok(Math.abs(fraction - saved.vertical) < .003, JSON.stringify({ fraction, saved }));
    const picker = page.getByLabel('Page number'); await picker.fill('1'); await picker.press('Enter');
    await page.waitForFunction(() => document.querySelector('.pdf-viewport').scrollTop === 0);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('pdf-view:workspace')).vertical === 0);
    await page.locator('[data-pdf-page="2"] .textLayer span').first().waitFor();
    await page.locator('.pdf-viewport').evaluate(el => { const p = el.querySelector('[data-pdf-page="2"]'); el.scrollTop = p.offsetTop - 8; });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('pdf-view:workspace')).vertical !== 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('pdf-view:workspace')).vertical), 1, 'the page gap saves the bottom of the page');
    await page.reload();
    await page.waitForFunction(() => { const el = document.querySelector('.pdf-viewport'), p = el?.querySelector('[data-pdf-page="1"]'); return p && Math.abs(el.scrollTop - p.offsetTop - p.offsetHeight) < 2; });
  });
});
test('PDF undo and redo preserve merged text before removing a box', async () => {
  await regression(async ({ page, remote }) => {
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Text box').click();
    const box = await page.locator('[data-pdf-page="1"]').boundingBox();
    await page.mouse.click(box.x + 100, box.y + 150);
    const text = page.getByRole('textbox', { name: 'PDF text box' });
    remote('Merged remotely'); await text.fill('Local');
    await page.waitForFunction(() => document.querySelector('textarea').value === 'Merged remotely');
    await button('Undo').click(); await button('Redo').click();
    assert.equal(await text.inputValue(), 'Merged remotely');
    remote('New remote text'); await text.fill('Next local');
    await page.waitForFunction(() => document.querySelector('textarea').value === 'New remote text');
    await button('Delete text box').click(); await button('Undo').click();
    assert.equal(await text.inputValue(), 'New remote text');
    await button('Redo').click(); await button('Undo').click();
    assert.equal(await text.inputValue(), 'New remote text');
  });
});

for (const engineName of ['webkit', 'chromium']) test(`iPad Pencil isolation, text taps and view restoration (${engineName})`, async () => {
  const engine = engineName === 'webkit' ? browserHarness(import.meta.url).webkit : chromium;
  await regression(async ({ page, disk, url }) => {
    // Register the native reader through the same component used by the host.
    await page.goto(new URL('/tests/browser/pdf-annotation-ui.html?nativeTools', url).href);
    await page.locator('[data-pdf-page="1"] .textLayer span').first().waitFor();
    const command = async (name, value) => { await page.evaluate(async ({ name, value }) => {
      const { pdfReaderControls } = await import('/src/lib/pdf-reader-controls.ts');
      pdfReaderControls.get().actions[name](value);
    }, { name, value });
      if (name === 'setDrawingTool') await page.waitForFunction(async value => (await import('/src/lib/pdf-reader-controls.ts')).pdfReaderControls.get().state.drawingTool === value, value);
    };
    const waitForInkSave = count => page.waitForFunction(async count =>
      document.querySelectorAll('[data-pdf-page="1"] svg path').length === count &&
      (await import('/src/lib/pdf-annotation-store.ts')).pdfAnnotationSaveStatusStore.state.pending === 0, count);
    await command('setDrawingTool', 'pen');
    await command('setDrawingColor', '#2455DA');
    await command('setDrawingWidth', 13);
    await command('setDrawingWidth', -1);
    assert.deepEqual(await page.locator('.pdf-viewport').evaluate(el => {
      const target = el.querySelector('[data-pdf-page="1"] > .absolute');
      const contact = { identifier: 9, target, clientX: 100, clientY: 150 };
      const dispatch = touchType => {
        const event = new Event('touchstart', { bubbles: true, cancelable: true });
        const touch = { ...contact, touchType };
        Object.defineProperties(event, { touches: { value: [touch] }, changedTouches: { value: [touch] } });
        target.dispatchEvent(event); return event.defaultPrevented;
      };
      return [dispatch('direct'), dispatch('stylus')];
    }), [false, true], 'only stylus scrolling is suppressed before a stroke');
    if (engineName === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      const bounds = await page.locator('.pdf-viewport').boundingBox();
      const x = bounds.x + bounds.width / 2, y = bounds.y + 300;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let dy = 20; dy <= 120; dy += 20) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - dy }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForFunction(() => document.querySelector('.pdf-viewport').scrollTop > 30);
      await page.locator('.pdf-viewport').evaluate(async el => {
        let last = el.scrollTop, stable = 0;
        while (stable < 5) {
          await new Promise(requestAnimationFrame);
          const next = el.scrollTop; stable = next === last ? stable + 1 : 0; last = next;
        }
        el.scrollTop = 0;
      });
    }
    // PointerEvents are synthetic: they test routing, not real Pencil hardware.
    const point = await page.locator('[data-pdf-page="1"]').boundingBox();
    const pointer = (type, pointerType, pointerId, x, y) => page.evaluate(({ type, pointerType, pointerId, x, y }) => {
      const element = document.querySelector('[data-pdf-page="1"] > .absolute');
      element.setPointerCapture = () => {}; // Synthetic Pencil has no browser-owned pointer to capture.
      element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType, pointerId, clientX: x, clientY: y }));
    }, { type, pointerType, pointerId, x, y });
    const x = point.x + point.width - 30, y = point.y + 150;
    await pointer('pointerdown', 'touch', 2, x, y); await pointer('pointerup', 'touch', 2, x + 40, y);
    assert.equal(readPdfCanvasMarks(disk).length, 0);
    await pointer('pointerdown', 'pen', 1, x, y);
    await pointer('pointermove', 'pen', 1, x + 20, y);
    await pointer('pointerdown', 'touch', 2, x, y);
    await pointer('pointercancel', 'touch', 2, x, y);
    await page.locator('.pdf-viewport').evaluate(el => {
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'scale', { value: 1.5 }); el.dispatchEvent(event);
      }
    });
    await pointer('pointermove', 'pen', 1, x + 40, y);
    await pointer('pointerup', 'pen', 1, x + 60, y);
    await waitForInkSave(1);
    assert.equal(readPdfCanvasMarks(disk).length, 1, 'touch cancellation and palm gestures leave the Pencil stroke intact');
    await command('setDrawingWidth', 2);
    await command('setDrawingColor', '#000000');
    const stroke = readPdfCanvasMarks(disk)[0];
    assert.equal(stroke.color, '#2455DA');
    assert.ok(Math.abs(stroke.width * point.width - 6.5) < 0.02);
    assert.ok(readPdfCanvasMarks(disk)[0].points.at(-1).x > 1, 'Pencil draws into the blank margin');
    await command('setDrawingTool', 'eraser');
    // Aim both inputs at the rendered stroke, even if the page moved since drawing.
    const ink = await page.locator('[data-pdf-page="1"] svg path').boundingBox();
    const eraseX = ink.x + ink.width / 2, eraseY = ink.y + ink.height / 2;
    await pointer('pointerdown', 'touch', 5, eraseX, eraseY); await pointer('pointerup', 'touch', 5, eraseX, eraseY);
    await waitForInkSave(1);
    assert.equal(readPdfCanvasMarks(disk).length, 1, 'a finger does not erase');
    await pointer('pointerdown', 'pen', 6, eraseX, eraseY); await pointer('pointerup', 'pen', 6, eraseX, eraseY);
    await waitForInkSave(0);
    assert.equal(readPdfCanvasMarks(disk).length, 0);
    await command('undo');
    await waitForInkSave(1);
    assert.equal(readPdfCanvasMarks(disk).length, 1);
    await command('redo');
    await waitForInkSave(0);
    assert.equal(readPdfCanvasMarks(disk).length, 0);
    await command('setDrawingTool', 'text');
    await pointer('pointerdown', 'touch', 3, x, y); await pointer('pointermove', 'touch', 3, x, y + 40); await pointer('pointerup', 'touch', 3, x, y + 40);
    assert.equal(await page.getByRole('textbox', { name: 'PDF text box' }).count(), 0);
    await pointer('pointerdown', 'touch', 4, x, y); await pointer('pointerup', 'touch', 4, x, y);
    const text = page.getByRole('textbox', { name: 'PDF text box' }); await text.waitFor(); await text.fill('iPad text');
    for (const name of ['Move text box', 'Delete text box']) {
      const bounds = await page.getByRole('button', { name, exact: true }).boundingBox();
      assert.ok(bounds.width >= 44 && bounds.height >= 44);
    }
    // Native keyboard insets shrink the PDF pane without resizing visualViewport.
    await page.locator('.pdf-viewer').evaluate(el => { el.style.height = '140px'; });
    await page.waitForFunction(() => {
      const input = document.querySelector('textarea[aria-label="PDF text box"]');
      const bounds = input.getBoundingClientRect(), viewport = input.closest('.pdf-viewport').getBoundingClientRect();
      return document.activeElement === input && bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
    });
    await page.locator('.pdf-viewer').evaluate(el => { el.style.height = ''; });
    await page.setViewportSize({ width: 500, height: 300 });
    await page.waitForFunction(() => {
      const bounds = document.querySelector('textarea[aria-label="PDF text box"]').getBoundingClientRect();
      return bounds.top >= 0 && bounds.bottom <= visualViewport.height;
    });
    // Finish editing so keyboard-resize handling no longer reveals the text box
    // while the reader scrolls away to the position we want to restore.
    await text.blur();
    await page.setViewportSize({ width: 500, height: 750 });
    await page.setViewportSize({ width: 900, height: 600 });
    // Let the fit-width resize observer finish centring the page before panning.
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.pdf-viewport');
      const paper = viewport.querySelector('[data-pdf-page="1"]');
      return viewport.clientWidth === 900 && Math.abs(paper.getBoundingClientRect().width - viewport.clientWidth) < 2;
    }, null, { timeout: 4000 });
    const beforePan = await page.evaluate(() => localStorage.getItem('pdf-view:text-pdf'));
    await page.locator('.pdf-viewport').evaluate(el => { el.scrollLeft = 730; el.scrollTop = 150; });
    await page.waitForFunction(before => localStorage.getItem('pdf-view:text-pdf') !== before, beforePan);
    await page.reload();
    await page.waitForFunction(() => { const el = document.querySelector('.pdf-viewport'); return el && Math.abs(el.scrollLeft - 730) < 2 && Math.abs(el.scrollTop - 150) < 2; });
    assert.equal(await page.getByRole('group', { name: 'PDF drawing tools' }).count(), 0);
  }, true, engine);
});

test('PDF text boxes reveal wrapped paragraphs when reading and editing', async () => {
  await regression(async ({ page }) => {
    const tool = page.getByRole('button', { name: 'Text box', exact: true });
    await tool.click();
    const box = await page.locator('[data-pdf-page="1"]').boundingBox();
    await page.mouse.click(box.x + 100, box.y + 150);
    const text = page.getByRole('textbox', { name: 'PDF text box' });
    await text.fill('A paragraph without manual line breaks. '.repeat(3));
    const fits = () => text.evaluate(el => el.clientHeight > 80 && el.scrollHeight <= el.clientHeight + 1);
    assert.ok(await fits());
    await tool.click();
    assert.ok(await fits());
    await tool.click();
    await text.fill('A paragraph much longer than the page. '.repeat(60));
    await tool.click();
    assert.ok(await text.evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).pointerEvents === 'auto'));
  });
});

for (const engine of [chromium, webkit]) test(`Desktop PDF text box resizes from its hover handle, wraps and reopens (${engine.name()})`, async () => {
  await regression(async ({ page, disk, url }) => {
    const tool = page.getByRole('button', { name: 'Text box', exact: true });
    const text = page.getByRole('textbox', { name: 'PDF text box' });
    const handle = page.getByRole('button', { name: 'Resize text box' });
    const saved = () => page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    const shown = opacity => page.waitForFunction(value => getComputedStyle(document.querySelector('button[aria-label="Resize text box"]')).opacity === value, opacity);
    const layout = () => text.evaluate(el => ({ width: el.parentElement.getBoundingClientRect().width, height: el.getBoundingClientRect().height, font: getComputedStyle(el).fontSize, fits: el.scrollHeight <= el.clientHeight + 1 }));
    await tool.click();
    const sheet = await page.locator('[data-pdf-page="1"]').boundingBox();
    await page.mouse.click(sheet.x + 100, sheet.y + 150);
    await text.fill('Resize this box and the words wrap to its new width. '.repeat(3));
    await saved();
    await page.mouse.move(sheet.x + 20, sheet.y + 20);
    await shown('0');
    const before = await layout();
    await text.hover();
    await shown('1');
    const grip = await handle.boundingBox();
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    await page.mouse.move(x, y, { steps: 10 });
    await page.mouse.down();
    await page.mouse.move(x + 180, y, { steps: 10 });
    await shown('1');
    assert.equal(readPdfCanvasMarks(disk)[0].width, undefined, 'nothing persists before release');
    await page.mouse.up();
    await saved();
    const wide = await layout();
    assert.ok(Math.abs(wide.width - before.width - 180) < 2, JSON.stringify({ before, wide }));
    assert.ok(wide.height < before.height && wide.fits, JSON.stringify({ before, wide }));
    assert.equal(wide.font, before.font);
    assert.ok(Math.abs(readPdfCanvasMarks(disk)[0].width * sheet.width - wide.width) < 2);
    await page.mouse.move(sheet.x + 20, sheet.y + 20, { steps: 10 });
    await shown('0');

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await saved();
    assert.equal(readPdfCanvasMarks(disk)[0].width, undefined, 'undo returns to automatic width');
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await saved();

    await page.goto(url);
    await text.waitFor();
    await tool.click();
    const reopened = await layout();
    assert.ok(Math.abs(reopened.width - wide.width) < 2, JSON.stringify({ wide, reopened }));
    assert.equal(reopened.font, wide.font);
  }, false, engine);
});

test('PDF ink keeps a pink stroke pink after picking a custom colour', async () => {
  await regression(async ({ page, disk }) => {
    const button = name => page.getByRole('button', { name, exact: true });
    const box = await page.locator('[data-pdf-page="1"]').boundingBox();
    const stroke = async y => {
      await page.mouse.move(box.x + 100, box.y + y); await page.mouse.down();
      await page.mouse.move(box.x + 250, box.y + y, { steps: 10 }); await page.mouse.up();
    };
    const custom = page.getByLabel('Custom colour');
    const choose = async pick => {
      await button('Colour and thickness').click();
      await pick();
      await page.keyboard.press('Escape');
      await custom.waitFor({ state: 'hidden' });
    };
    await button('Draw on PDF').click();
    await choose(() => button('Pink').click());
    await stroke(200);
    await choose(() => custom.fill('#0f9ea8'));
    await stroke(300);
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    const colors = readPdfCanvasMarks(disk).sort((a, b) => a.points[0].y - b.points[0].y).map(mark => mark.color);
    assert.deepEqual(colors, ['#E6499A', '#0f9ea8']);
  });
});
