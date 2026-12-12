import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import * as Y from 'yjs';
import { browserHarness, installTestBridge } from './support/browser.mjs';
import { textPdfBytes } from './browser/pdf-text-selection-pdf.mjs';
import { readPdfCanvasMarks, createPdfCanvasMark, updatePdfTextBox } from '../src/lib/pdf-canvas-marks.ts';

test('PDF workspace draws across page edges, edits boxes, pans, and reopens without losing marks', async () => {
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  const disk = new Y.Doc();
  let saves = 0;
  try {
    await server.listen();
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
    await button('Draw on PDF').click();
    const box = await page.locator('[data-pdf-page="1"]').boundingBox();
    await page.mouse.move(box.x + box.width - 50, box.y + 190); await page.mouse.down();
    await page.mouse.move(box.x + box.width + 90, box.y + 230, { steps: 25 });
    assert.equal(saves, 0, 'pointer moves must not persist partial strokes');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(saves, 1, 'one update per finished stroke');
    const ink = readPdfCanvasMarks(disk)[0];
    assert.equal(ink.kind, 'ink');
    assert.ok(ink.points[0].x < 1 && ink.points.at(-1).x > 1);
    await button('Eraser').click();
    await page.mouse.click(box.x + box.width - 20, box.y + 199);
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
    const handle = await button('Move text box').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 30, handle.y + handle.height / 2 + 10, { steps: 5 }); await page.mouse.up();
    await button('Pan PDF').click();
    await page.mouse.move(box.x + 180, box.y + 90); await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 90, { steps: 15 }); await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    const expected = readPdfCanvasMarks(disk);
    assert.equal(expected.length, 2);
    assert.equal(expected.find(mark => mark.kind === 'text').body, 'Outside the page');
    assert.ok(expected.find(mark => mark.kind === 'text').x > 1.1);
    const left = await page.locator('[data-pdf-page="1"]').evaluate(el => el.getBoundingClientRect().left);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await page.goto(url);
    await text.waitFor();
    assert.equal(await text.inputValue(), 'Outside the page');
    assert.deepEqual(readPdfCanvasMarks(disk), expected);
    assert.ok(Math.abs(left - await page.locator('[data-pdf-page="1"]').evaluate(el => el.getBoundingClientRect().left)) < 1);
    await button('Zoom in').click();
    await page.getByLabel('Zoom level').filter({ hasText: '110%' }).waitFor();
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

  } finally { await browser?.close(); await server.close(); disk.destroy(); }
});

async function regression(run, ios = false, engine = chromium) {
  let remoteBody;
  const server = await browserHarness(import.meta.url).createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  const disk = new Y.Doc();
  let saves = 0;
  try {
    await server.listen();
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
  } finally { await browser?.close(); await server.close(); disk.destroy(); }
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
test('PDF reopen restores a vertical fraction across zoom and viewport changes', async () => {
  await regression(async ({ page, url }) => {
    await page.locator('.pdf-viewport').evaluate(el => { el.scrollTop = 500; });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('pdf-view:workspace')).vertical > 0, null, { timeout: 3000 });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pdf-view:workspace')));
    // Unmount the viewer before editing its saved state so a resize cannot
    // persist the live zoom over the next open's test setup.
    await page.goto(new URL('/files', url).href);
    await page.setViewportSize({ width: 1100, height: 650 });
    await page.evaluate(() => { const state = JSON.parse(localStorage.getItem('pdf-view:workspace')); state.zoom = 1.5; localStorage.setItem('pdf-view:workspace', JSON.stringify(state)); });
    await page.goto(url);
    await page.getByLabel('Zoom level').filter({ hasText: '150%' }).waitFor();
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
    await command('setDrawingTool', 'pen');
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
    await page.waitForFunction(() => document.querySelectorAll('[data-pdf-page="1"] svg path').length >= 2);
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(readPdfCanvasMarks(disk).length, 1, 'touch cancellation and palm gestures leave the Pencil stroke intact');
    assert.ok(readPdfCanvasMarks(disk)[0].points.at(-1).x > 1, 'Pencil draws into the blank margin');
    await command('setDrawingTool', 'eraser');
    await pointer('pointerdown', 'touch', 5, x + 20, y); await pointer('pointerup', 'touch', 5, x + 20, y);
    assert.equal(readPdfCanvasMarks(disk).length, 1, 'a finger does not erase');
    await pointer('pointerdown', 'pen', 6, x + 20, y); await pointer('pointerup', 'pen', 6, x + 20, y);
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(readPdfCanvasMarks(disk).length, 0);
    await command('undo');
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
    assert.equal(readPdfCanvasMarks(disk).length, 1);
    await command('redo');
    await page.waitForFunction(() => !document.querySelector('.pdf-viewer [role="status"]'));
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
    await page.locator('.pdf-viewport').evaluate(el => { el.scrollLeft = 730; el.scrollTop = 150; });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('pdf-view:text-pdf'))?.horizontal === 730);
    await page.reload();
    await page.waitForFunction(() => { const el = document.querySelector('.pdf-viewport'); return el && Math.abs(el.scrollLeft - 730) < 2 && Math.abs(el.scrollTop - 150) < 2; });
    assert.equal(await page.getByRole('group', { name: 'PDF drawing tools' }).count(), 0);
  }, true, engine);
});
