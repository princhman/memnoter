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
        if (command === 'publish_document') { assertReceipt(args.expectedContentId); return { ...state.record }; }
        return [];
      } } });
      function assertReceipt(expected) { if (expected !== state.record.contentId) throw new Error('STALE_DOCUMENT_CONTENT'); }
    }, { base64: source.toString('base64') });
    const url = `http://localhost:${server.httpServer.address().port}/files/deck`;
    await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
    await page.getByRole('button', { name: 'Add files…', exact: true }).click();
    await page.getByRole('button', { name: /^Lecture/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open full screen', exact: true }).click();
    await page.locator('.presentation-canvas .pptx-surface__slide').waitFor();
    await page.getByRole('button', { name: 'Text box', exact: true }).waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('button[aria-label="Text box"]')?.disabled);
    await page.waitForFunction(() => {
      const preview = document.querySelector('.presentation-thumbnail > img');
      return preview?.complete && preview.naturalWidth >= preview.clientWidth * 2;
    });
    assert.ok(await page.locator('.presentation-thumbnail > img').first().evaluate(image => Math.abs(image.naturalHeight - image.naturalWidth * image.clientHeight / image.clientWidth) <= 1), 'the 4:3 fixture keeps its displayed thumbnail viewport and letterboxing');
    const firstPreview = await page.locator('.presentation-thumbnail > img').first().getAttribute('src');
    const title = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
    const titleBounds = await title.boundingBox(); await page.mouse.dblclick(titleBounds.x + titleBounds.width / 2, titleBounds.y + titleBounds.height / 2);
    await page.keyboard.press('Home'); await page.keyboard.type('Edited ', { delay: 25 });
    await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('Edited'));
    await page.waitForFunction(before => {
      const preview = document.querySelector('.presentation-thumbnail > img');
      return preview?.complete && preview.src !== before;
    }, firstPreview);

    await page.keyboard.press('Control+Shift+k');
    await page.getByRole('textbox', { name: 'Link URL', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await mkdir('/tmp/pptx-spike/proof', { recursive: true });
    await page.screenshot({ path: `/tmp/pptx-spike/proof/text-selected-${process.env.BROWSER ?? 'webkit'}-light.png` });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.screenshot({ path: `/tmp/pptx-spike/proof/text-selected-${process.env.BROWSER ?? 'webkit'}-dark.png` });
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    const pictures = await page.evaluate(() => [1, 3].map(ratio => {
      const canvas = document.createElement('canvas'); canvas.width = 60 * ratio; canvas.height = 60;
      const context = canvas.getContext('2d'); context.fillStyle = ratio === 1 ? '#777777' : '#aa3377'; context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    }));
    const imageCount = await page.locator('.presentation-canvas svg image').count();
    const insertPicture = page.waitForEvent('filechooser'); await page.getByRole('button', { name: 'Image', exact: true }).click();
    await (await insertPicture).setFiles({ name: 'square.png', mimeType: 'image/png', buffer: Buffer.from(pictures[0], 'base64') });
    await page.waitForFunction(count => document.querySelectorAll('.presentation-canvas svg image').length === count + 1, imageCount);
    const frameBefore = await page.locator('.presentation-canvas .pptx-surface__outline').last().boundingBox();
    const picture = page.locator('.presentation-canvas svg image').last();
    const originalHref = await picture.getAttribute('href');
    await page.getByRole('button', { name: 'Image actions', exact: true }).click();
    const replacePicture = page.waitForEvent('filechooser'); await page.getByRole('menuitem', { name: 'Replace image', exact: true }).click();
    await (await replacePicture).setFiles({ name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(pictures[1], 'base64') });
    await page.waitForFunction(href => [...document.querySelectorAll('.presentation-canvas svg image')].at(-1)?.getAttribute('href') !== href, originalHref);
    const frameAfter = await page.locator('.presentation-canvas .pptx-surface__outline').last().boundingBox();
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(frameBefore[key] - frameAfter[key]) < 1, `replacement keeps frame ${key}`);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForFunction(count => document.querySelectorAll('.presentation-canvas svg image').length === count, imageCount);
    await page.getByRole('button', { name: 'Text box', exact: true }).click();
    await page.keyboard.type('New text box', { delay: 20 });
    await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('New text box'));
    await page.keyboard.press('Escape');
    const outline = page.locator('.presentation-canvas .pptx-surface__outline').last();
    const bounds = await outline.boundingBox(); assert.ok(bounds);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width / 2 + 70, bounds.y + bounds.height / 2 + 40, { steps: 10 }); await page.mouse.up();
    await page.getByRole('button', { name: 'Slide 1', exact: true }).click();
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await page.waitForFunction(() => document.querySelectorAll('.presentation-slide').length === 3);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.presentation-slide').length === 2);
    await page.getByRole('button', { name: 'Slide 1', exact: true }).click();
    await page.keyboard.press('Control+Alt+Shift+Enter');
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
    if (process.env.BROWSER === 'chromium') {
      await page.getByRole('button', { name: 'More presentation actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Print / Save as PDF', exact: true }).click();
      await page.locator('#presentation-print section').first().waitFor({ state: 'attached' });
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
      assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length, 2);
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    }
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});

test('app slide and thumbnail pixels use bundled Calibri and Cambria substitutes', async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : undefined);
    for (const family of ['Calibri', 'Calibri Light', 'Cambria']) {
      const zip = await JSZip.loadAsync(source);
      for (const name of Object.keys(zip.files).filter(name => name.endsWith('.xml'))) zip.file(name, (await zip.file(name).async('string')).replace(/typeface="Calibri(?: Light)?"/g, `typeface="${family}"`));
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const responses = [];
      page.on('response', response => { if (/\.(ttf|otf|wasm)(\?|$)/.test(response.url())) responses.push({ url: response.url(), status: response.status(), type: response.headers()['content-type'] }); });
      await page.addInitScript(({ base64 }) => {
        new MutationObserver(() => {
          const svg = document.querySelector('.presentation-slide[aria-label="Slide 1"] .presentation-thumbnail svg');
          if (svg?.querySelector('text')) window.fontPreview = svg.cloneNode(true);
        }).observe(document, { childList: true, subtree: true });
        const record = { id: 'fonts', moduleId: 'module', moduleName: 'Notes', name: 'Font proof.pptx', kind: 'pptx', available: true, contentId: 'original' };
        window.installTestBridge({ tauri: { invoke: async command => {
          if (command.startsWith('plugin:')) return 1;
          if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
          if (command === 'get_content') return { state: [], updates: [], files: [] };
          if (command === 'list_documents') return [record];
          if (command === 'read_document_content') return { contentId: record.contentId, base64 };
          return [];
        } } });
      }, { base64: await zip.generateAsync({ type: 'base64' }) });
      await page.goto(`http://localhost:${server.httpServer.address().port}/files/fonts`);
      await page.waitForFunction(() => !document.querySelector('button[aria-label=\"Text box\"]')?.disabled && !!document.querySelector('.presentation-canvas svg text'));
      await page.evaluate(() => document.fonts.ready);
      const surfaces = ['.presentation-canvas .pptx-surface__slide', '.presentation-slide[aria-label="Slide 1"] .presentation-thumbnail'];
      await page.waitForFunction(() => document.querySelector('.presentation-thumbnail > img')?.complete && !!window.fontPreview);
      assert.ok(responses.some(response => response.url.endsWith('.wasm') && response.status === 200 && response.type === 'application/wasm'), 'the app loads the actual shaping binary');
      const file = family === 'Cambria' ? 'Caladea-Regular.ttf' : 'Carlito-Regular.ttf';
      assert.ok(responses.some(response => response.url.includes(file) && response.status === 200), `${family}: app requested the bundled face successfully`);
      await page.evaluate(async file => {
        const url = (await import(`/src/assets/presentation-fonts/${file}?url`)).default;
        const face = new FontFace('ReferencePresentationFace', await (await fetch(url)).arrayBuffer());
        await face.load(); document.fonts.add(face);
      }, file);
      for (const selector of surfaces) {
        const surface = page.locator(selector);
        const actual = await surface.screenshot({ animations: 'disabled' });
        const bitmap = selector === surfaces[1];
        if (bitmap) {
          await surface.evaluate(element => element.replaceChildren(window.fontPreview.cloneNode(true)));
          const scale = await surface.locator('svg').evaluate(svg => {
            const matrix = svg.getScreenCTM();
            return Math.abs(matrix.a / matrix.d - 1);
          });
          assert.ok(scale < 0.001, 'the 4:3 slide retains its proportions in the widescreen rail');
        }
        const target = `${selector} text`;
        const diagnostic = await page.locator(target).evaluateAll(nodes => nodes.filter(node => node.textContent === 'Title of the first slide').map(node => ({ family: node.getAttribute('font-family'), computed: getComputedStyle(node).fontFamily, weight: getComputedStyle(node).fontWeight, loaded: [...document.fonts].some(face => face.family === node.getAttribute('font-family')?.split(',')[0] && face.status === 'loaded') })));
        assert.equal(diagnostic.length, 1);
        const override = name => page.locator(target).evaluateAll((nodes, name) => { for (const node of nodes.filter(node => node.textContent === 'Title of the first slide')) node.style.fontFamily = name; }, name);
        await override('ReferencePresentationFace');
        const expected = await surface.screenshot({ animations: 'disabled' });
        await override('Arial, sans-serif');
        const wrong = await surface.screenshot({ animations: 'disabled' });
        const differences = await page.evaluate(async ({ images, bitmap }) => {
          const pixels = await Promise.all(images.map(async base64 => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
            const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
            const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); image.close();
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
          }));
          // Compare glyph silhouettes: compositing changes SVG antialiasing even
          // when the thumbnail PNG is identical. Only the title changes font.
          if (bitmap) {
            const ink = pixels.map(data => Array.from({ length: data.length / 4 }, (_, index) =>
              data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2] < 128 * 3));
            return ink.slice(1).map(other => ink[0].reduce((count, value, index) =>
              count + (ink[1][index] !== ink[2][index] && value !== other[index] ? 1 : 0), 0));
          }
          return pixels.slice(1).map(other => pixels[0].reduce((count, value, index) => count + (value !== other[index] ? 1 : 0), 0));
        }, { images: [actual, expected, wrong].map(bytes => bytes.toString('base64')), bitmap });
        console.log('app font pixels', { family, selector, diagnostic, expectedDifferences: differences[0], arialDifferences: differences[1] });
        assert.equal(diagnostic[0].loaded, true, `${family}: painted face remains registered`);
        if (bitmap) assert.ok(differences[0] < differences[1] * 0.7, `${family}: raster preview matches bundled glyphs more closely than Arial`);
        else assert.equal(differences[0], 0, `${family}: app ${selector} paints the bundled face pixels`);
        assert.ok(differences[1] > 10, `${family}: app ${selector} must differ from Arial`);
        await override('');
      }
      if (family === 'Calibri') {
        await page.getByRole('button', { name: 'New slide layouts', exact: true }).click();
        const layout = page.locator('.presentation-layout-preview svg').first();
        await layout.waitFor();
        const ratio = await layout.evaluate(svg => {
          const bounds = svg.getBoundingClientRect();
          return bounds.width / bounds.height;
        });
        assert.ok(Math.abs(ratio - 4 / 3) < 0.01, 'layout picker preserves the deck aspect ratio');
      }
      await page.close();
    }
  } finally { await browser?.close(); await server.close(); }
});
