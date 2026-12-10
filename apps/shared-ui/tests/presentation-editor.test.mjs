import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

// The real entry page owns navigation and close capture. Only the native byte
// store is substituted; all editing, pointer movement and ZIP writes are real.
test('presentation edits, slide operations and immediate close preserve the deck', async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : undefined);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(30000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({ base64 }) => {
      const record = { id: 'deck', moduleId: 'module', moduleName: 'Notes', name: 'Lecture.pptx', kind: 'pptx', size: 39083, pageCount: null, createdAt: 0, available: true, contentId: 'v1' };
      const state = JSON.parse(localStorage.getItem('presentation-fixture') ?? 'null') ?? { record, base64, saves: 0, imported: false };
      const persist = () => localStorage.setItem('presentation-fixture', JSON.stringify(state));
      window.presentationFixture = state;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'list_documents') return state.imported ? [{ ...state.record }] : [];
        if (command === 'pick_documents') { state.imported = true; persist(); return [{ Ok: { kind: 'document', document: { ...state.record } } }]; }
        if (command === 'read_document_content') return { contentId: state.record.contentId, base64: state.base64 };
        if (command === 'save_document_content') { assertReceipt(args.expectedContentId); state.base64 = args.bytesBase64; state.record.contentId = 'save-' + ++state.saves; persist(); return { ...state.record }; }
        if (command === 'publish_document') return { ...state.record };
        return [];
      } } });
      function assertReceipt(expected) { if (expected !== state.record.contentId) throw new Error('STALE_DOCUMENT_CONTENT'); }
    }, { base64: source.toString('base64') });
    const url = `http://localhost:${server.httpServer.address().port}/files/deck`;
    await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
    await page.getByRole('button', { name: 'Add file', exact: true }).click();
    await page.getByRole('link', { name: /Lecture/ }).click();
    await page.locator('.presentation-canvas .pptx-surface__slide').waitFor();
    await page.getByRole('button', { name: 'Text box', exact: true }).waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('button[aria-label="Text box"]')?.disabled);
    const title = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
    const titleBounds = await title.boundingBox(); await page.mouse.dblclick(titleBounds.x + titleBounds.width / 2, titleBounds.y + titleBounds.height / 2);
    await page.keyboard.press('Home'); await page.keyboard.type('Edited ', { delay: 25 });
    await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('Edited'));
    await mkdir('/tmp/pptx-spike/proof', { recursive: true });
    await page.screenshot({ path: `/tmp/pptx-spike/proof/text-selected-${process.env.BROWSER ?? 'webkit'}-light.png` });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.screenshot({ path: `/tmp/pptx-spike/proof/text-selected-${process.env.BROWSER ?? 'webkit'}-dark.png` });
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.getByRole('button', { name: 'Text box', exact: true }).click();
    await page.keyboard.type('New text box', { delay: 20 });
    await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('New text box'));
    await page.keyboard.press('Escape');
    const outline = page.locator('.presentation-canvas .pptx-surface__outline').last();
    const bounds = await outline.boundingBox(); assert.ok(bounds);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width / 2 + 70, bounds.y + bounds.height / 2 + 40, { steps: 10 }); await page.mouse.up();
    await page.getByRole('button', { name: 'Slide 1', exact: true }).click();
    await page.keyboard.press('Control+d');
    await page.waitForFunction(() => document.querySelectorAll('.presentation-slide').length === 3);
    const third = page.getByRole('button', { name: 'Slide 3', exact: true });
    await third.dragTo(page.getByRole('button', { name: 'Slide 1', exact: true }));
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('.presentation-slide').length === 2);
    // Undo deletion, reorder and duplication, plus the text box and its move.
    for (let i = 0; i < 20 && await page.getByRole('button', { name: 'Undo', exact: true }).isEnabled(); i++) await page.getByRole('button', { name: 'Undo', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Undo', exact: true }).isDisabled(), true);
    assert.equal(await page.locator('.presentation-slide').count(), 2);
    await page.getByRole('button', { name: 'Slide 1', exact: true }).click();
    const text = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
    const textBounds = await text.boundingBox(); await page.mouse.dblclick(textBounds.x + textBounds.width / 2, textBounds.y + textBounds.height / 2); await page.keyboard.press('Home'); await page.keyboard.type('Before close ', { delay: 0 });
    await page.getByRole('button', { name: 'Files', exact: true }).last().click();
    await page.waitForFunction(() => !document.querySelector('.presentation-editor'));
    await page.waitForFunction(() => window.presentationFixture.saves > 0);
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.presentationFixture.base64), { base64: true });
    assert.match(await saved.file('ppt/slides/slide1.xml').async('string'), /Before close/);
    const original = await JSZip.loadAsync(source);
    const changed = [];
    for (const name of Object.keys(original.files).filter(name => !original.files[name].dir)) {
      if (!saved.file(name) || !Buffer.from(await original.file(name).async('uint8array')).equals(Buffer.from(await saved.file(name).async('uint8array')))) changed.push(name);
    }
    assert.deepEqual(changed, ['ppt/slides/slide1.xml']);
    await page.goto(url);
    await page.locator('.presentation-canvas svg text').filter({ hasText: 'Before close' }).first().waitFor();
    const workerProof = await page.evaluate(async base64 => {
      const { createPptxEditor } = await import('/node_modules/@pptx-editor.dev/core/dist/editor.js');
      const { backgroundPresentationSave } = await import('/src/lib/presentation/background-save.ts');
      const editor = createPptxEditor();
      const opened = await editor.load(Uint8Array.from(atob(base64), char => char.charCodeAt(0)));
      if (!opened.ok || !editor.exec({ type: 'insertTextBox' }).ok || !editor.input('text', 'Worker capture').ok) throw new Error('Parity setup failed');
      const expected = editor.save();
      const NativeWorker = window.Worker;
      let messages = 0;
      let workerErrors = 0;
      window.Worker = class extends NativeWorker {
        constructor(...args) { super(...args); this.addEventListener('message', event => { if (event.data.ok) messages++; else workerErrors++; }); this.addEventListener('error', () => workerErrors++); }
      };
      const saving = backgroundPresentationSave(editor);
      const actual = new Uint8Array(await saving.save()); saving.dispose();
      window.Worker = class { constructor() { throw new Error('Worker unavailable'); } };
      const fallback = backgroundPresentationSave(editor);
      const fallbackBytes = new Uint8Array(await fallback.save()); fallback.dispose();
      window.Worker = NativeWorker;
      const equal = bytes => expected && bytes.length === expected.length && expected.every((value, index) => value === bytes[index]);
      editor.destroy();
      return { messages, workerErrors, workerEqual: equal(actual), fallbackEqual: equal(fallbackBytes) };
    }, source.toString('base64'));
    assert.deepEqual(workerProof, { messages: 1, workerErrors: 0, workerEqual: true, fallbackEqual: true });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});

test('authored Calibri and Cambria paint the bundled metric-compatible pixels', async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const variants = [];
  for (const family of ['Calibri', 'Calibri Light', 'Cambria']) {
    const zip = await JSZip.loadAsync(source);
    for (const name of Object.keys(zip.files).filter(name => name.endsWith('.xml'))) {
      zip.file(name, (await zip.file(name).async('string')).replace(/typeface="Calibri(?: Light)?"/g, `typeface="${family}"`));
    }
    variants.push({ family, base64: await zip.generateAsync({ type: 'base64' }) });
  }
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : undefined);
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const pixels = await page.evaluate(async variants => {
      const { createPptxEditor } = await import('/node_modules/@pptx-editor.dev/core/dist/editor.js');
      const { presentationFonts } = await import('/src/lib/presentation/fonts.ts');
      const results = [];
      for (const variant of variants) {
        const fontErrors = [];
        const editor = createPptxEditor({ fonts: presentationFonts, onFontError: error => fontErrors.push(String(error.diagnostic ?? error.code)) });
        const result = await editor.load(Uint8Array.from(atob(variant.base64), c => c.charCodeAt(0)));
        if (!result.ok) throw new Error('Font fixture failed to open');
        const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:540px'; document.body.append(host); editor.attach(host);
        await document.fonts.ready;
        await new Promise((resolve, reject) => {
          const deadline = performance.now() + 5000;
          const ready = () => {
            const title = [...host.querySelectorAll('svg text')].find(node => node.textContent === 'Title of the first slide');
            const family = title?.getAttribute('font-family')?.split(',')[0].replaceAll('"', '');
            if (!editor.fontMeasurement().resolving && editor.session.faces.some(face => face.id === family) && [...document.fonts].some(face => face.family === family && face.status === 'loaded')) resolve();
            else if (performance.now() > deadline) reject(new Error('Paint did not adopt the loaded font generation'));
            else requestAnimationFrame(ready);
          }; ready();
        });
        let text = [...host.querySelectorAll('svg text')].find(node => node.textContent === 'Title of the first slide');
        if (!text) throw new Error('No painted title');
        const file = variant.family === 'Cambria' ? 'Caladea-Regular.ttf' : 'Carlito-Regular.ttf';
        const url = (await import(`/src/assets/presentation-fonts/${file}?url`)).default;
        const expected = new FontFace('ExpectedPresentationFace', await (await fetch(url)).arrayBuffer());
        await expected.load(); document.fonts.add(expected);
        const paint = family => {
          const canvas = document.createElement('canvas'); canvas.width = 1000; canvas.height = 100;
          const context = canvas.getContext('2d');
          context.font = `44px ${family}`; context.fillText('Title of the first slide', 10, 65);
          return context.getImageData(0, 0, 1000, 100).data;
        };
        await new Promise((resolve, reject) => {
          const deadline = performance.now() + 5000;
          const painted = () => {
            text = [...host.querySelectorAll('svg text')].find(node => node.textContent === 'Title of the first slide');
            const family = text?.getAttribute('font-family')?.split(',')[0];
            if (!editor.fontMeasurement().resolving && editor.session.faces.some(face => face.id === family) && [...document.fonts].some(face => face.family === family && face.status === 'loaded')) resolve();
            else if (performance.now() > deadline) reject(new Error('Font generation did not paint'));
            else requestAnimationFrame(painted);
          }; painted();
        });
        const actual = paint(text.getAttribute('font-family'));
        const reference = paint('ExpectedPresentationFace');
        const wrong = paint('Arial, sans-serif');
        results.push({ family: variant.family, paintedFamily: text.getAttribute("font-family"), fontErrors, expectedDifferences: actual.reduce((count, value, index) => count + (value !== reference[index] ? 1 : 0), 0), arialDifferences: actual.reduce((count, value, index) => count + (value !== wrong[index] ? 1 : 0), 0) });
        document.fonts.delete(expected); editor.destroy(); host.remove();
      }
      return results;
    }, variants);
    console.log("font pixel proof", pixels);
    for (const result of pixels) {
      assert.deepEqual(result.fontErrors, []);
      assert.equal(result.expectedDifferences, 0, `${result.family} paints exactly the bundled face`);
      assert.ok(result.arialDifferences > 100, `${result.family} must not paint Arial pixels`);
    }
  } finally { await browser?.close(); await server.close(); }
});
