import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserHarness } from './support/browser.mjs';

test('worker metafile conversion preserves engine pixels, source bytes and cancellation', async () => {
  const source = await readFile(new URL('./fixtures/presentation/bitmap.emf', import.meta.url));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const result = await page.evaluate(async source => {
      const { convertMetafileInWorker } = await import('/src/lib/presentation/metafile-worker.ts');
      const { convertMetafileToDataUrl } = await import('/node_modules/emf-converter/dist/browser.mjs');
      const bytes = Uint8Array.from(source);
      const NativeWorker = window.Worker; let successfulReplies = 0;
      window.Worker = class extends NativeWorker {
        constructor(...args) { super(...args); this.addEventListener('message', event => { if (event.data.ok && event.data.png) successfulReplies++; }); }
      };
      const png = await convertMetafileInWorker(bytes, []);
      const expected = await convertMetafileToDataUrl(bytes, { maxWidth: 4096, maxHeight: 4096, maxCanvasDimension: 4096, dpiScale: 2, timeoutMs: 10000 });
      if (!png || !expected) throw Error('Metafile did not convert');
      async function pixels(blob) {
        const image = await createImageBitmap(blob);
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0); image.close();
        return { width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
      }
      const actual = await pixels(new Blob([png], { type: 'image/png' }));
      const reference = await pixels(await (await fetch(expected)).blob());
      const controller = new AbortController();
      const cancelling = convertMetafileInWorker(bytes, [], controller.signal); controller.abort();
      const cancelled = await cancelling;
      window.Worker = NativeWorker;
      return { successfulReplies, width: actual.width, height: actual.height, expectedWidth: reference.width, expectedHeight: reference.height, differences: actual.data.reduce((n, value, i) => n + (value !== reference.data[i] ? 1 : 0), 0), sourceIntact: bytes.length === source.length && bytes.every((value, i) => value === source[i]), cancelled: cancelled === undefined };
    }, [...source]);
    assert.equal(result.successfulReplies, 1);
    assert.ok(result.width > 0); assert.equal(result.width, result.expectedWidth); assert.equal(result.height, result.expectedHeight);
    assert.equal(result.differences, 0); assert.equal(result.sourceIntact, true); assert.equal(result.cancelled, true);
  } finally { await browser?.close(); await server.close(); }
});

test('edits during sliced cache warming save exactly the engine bytes', async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage(); await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const result = await page.evaluate(async source => {
      const { createPptxEditor } = await import('/node_modules/@pptx-editor.dev/core/dist/editor.js');
      const { backgroundPresentationSave } = await import('/src/lib/presentation/background-save.ts');
      const expected = createPptxEditor({ fixedMeasurer: true }), actual = createPptxEditor({ fixedMeasurer: true });
      for (const editor of [expected, actual]) { const result = await editor.load(Uint8Array.from(source)); if (!result.ok || !editor.finishOpening()) throw Error('Open failed'); }
      const warming = actual.warmSaveCache(); warming.next();
      for (const editor of [expected, actual]) if (!editor.exec({ type: 'setNotes', index: 0, text: 'Typed while old roots are warming' }).ok) throw Error('Edit failed');
      for (const step of warming) { void step; await new Promise(resolve => setTimeout(resolve, 0)); }
      const saving = backgroundPresentationSave(actual); saving.activate();
      const saved = new Uint8Array(await saving.save()), reference = expected.save();
      const equal = saved.length === reference.length && saved.every((byte, i) => byte === reference[i]);
      saving.dispose(); actual.destroy(); expected.destroy();
      return { equal, length: saved.length };
    }, [...source]);
    assert.ok(result.length > 0); assert.equal(result.equal, true);
  } finally { await browser?.close(); await server.close(); }
});

test('a converted picture invalidates its slide without invalidating unrelated thumbnails', async () => {
  const zip = await (await import('jszip')).default.loadAsync(await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url)));
  const emf = await readFile(new URL('./fixtures/presentation/bitmap.emf', import.meta.url));
  const p = 'http://schemas.openxmlformats.org/presentationml/2006/main', a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  zip.file('ppt/media/bitmap.emf', emf);
  zip.file('ppt/slides/slide2.xml', (await zip.file('ppt/slides/slide2.xml').async('string')).replace('</p:spTree>', `<p:pic xmlns:p="${p}" xmlns:a="${a}"><p:nvPicPr><p:cNvPr id="900" name="Bitmap"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="bitmap"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="2000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree>`));
  zip.file('ppt/slides/_rels/slide2.xml.rels', (await zip.file('ppt/slides/_rels/slide2.xml.rels').async('string')).replace('</Relationships>', '<Relationship Id="bitmap" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/bitmap.emf"/></Relationships>'));
  zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml').async('string')).replace('</Types>', '<Default Extension="emf" ContentType="image/x-emf"/></Types>'));
  const source = await zip.generateAsync({ type: 'uint8array' });
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage(); await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const result = await page.evaluate(async ({ source, emf }) => {
      const { createPptxEditor } = await import('/node_modules/@pptx-editor.dev/core/dist/editor.js');
      const { installDrawingRenderers } = await import('/node_modules/@pptx-editor.dev/core/dist/layout.js');
      const { convertMetafileToDataUrl } = await import('/node_modules/emf-converter/dist/browser.mjs');
      const url = await convertMetafileToDataUrl(Uint8Array.from(emf)); if (!url) throw Error('Bitmap failed');
      // Converted metafiles can dwarf the rail; their display copy must stay small.
      const canvas = document.createElement('canvas'); canvas.width = 2400; canvas.height = 1600;
      const context = canvas.getContext('2d'); context.fillStyle = '#ff0000'; context.fillRect(0, 0, 2400, 1600);
      const png = new Uint8Array(await (await fetch(canvas.toDataURL())).arrayBuffer());
      const { scalePictureInWorker } = await import('/src/lib/presentation/scale-picture.ts');
      let complete;
      installDrawingRenderers({ metafile: () => new Promise(resolve => { complete = resolve; }), scalePicture: scalePictureInWorker });
      const editor = createPptxEditor({ fixedMeasurer: true }); if (!(await editor.load(Uint8Array.from(source))).ok) throw Error('Open failed');
      const host = document.createElement('div'); document.body.append(host); const dispose = editor.renderThumbnail(1, host);
      const before = editor.snapshot().slides.map(slide => slide.key);
      const pendingBefore = !!host.querySelector('[data-pptx-picture-pending]');
      if (!complete) throw Error('Picture conversion did not start'); complete(png);
      const deadline = performance.now() + 3000;
      while (editor.snapshot().slides[1].key === before[1] && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      const after = editor.snapshot().slides.map(slide => slide.key);
      let thumbnailSize, thumbnailPixel;
      const scaledDeadline = performance.now() + 5000;
      while (performance.now() < scaledDeadline) {
        editor.renderThumbnail(1, host, { managed: true });
        const href = host.querySelector('image')?.getAttribute('href');
        if (href) {
          const image = await createImageBitmap(await (await fetch(href)).blob());
          thumbnailSize = { width: image.width, height: image.height };
          const sample = document.createElement('canvas'); sample.width = image.width; sample.height = image.height;
          const context = sample.getContext('2d'); context.drawImage(image, 0, 0);
          thumbnailPixel = [...context.getImageData(100, 100, 1, 1).data]; image.close(); break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const pendingAfter = !!host.querySelector('[data-pptx-picture-pending]');
      editor.renderThumbnail(1, host, { managed: true, imageEdge: 300 });
      const reusedLargerPreview = !!host.querySelector('image') && !host.querySelector('[data-pptx-picture-pending]');
      dispose(); editor.destroy(); host.remove();
      return { pendingBefore, pendingAfter, reusedLargerPreview, unrelatedUnchanged: before[0] === after[0], pictureChanged: before[1] !== after[1], thumbnailSize, thumbnailPixel };

    }, { source: [...source], emf: [...emf] });
    assert.equal(result.pendingBefore, true); assert.equal(result.pendingAfter, false); assert.equal(result.reusedLargerPreview, true);
    assert.equal(result.pictureChanged, true); assert.equal(result.unrelatedUnchanged, true);
    assert.deepEqual(result.thumbnailSize, { width: 560, height: 373 });
    assert.deepEqual(result.thumbnailPixel, [255, 0, 0, 255]);
  } finally { await browser?.close(); await server.close(); }
});

test('a released thumbnail paints again when its scrolled container is reused', async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage(); await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const result = await page.evaluate(async source => {
      const { createPptxEditor } = await import('/node_modules/@pptx-editor.dev/core/dist/editor.js');
      const editor = createPptxEditor({ fixedMeasurer: true }); if (!(await editor.load(Uint8Array.from(source))).ok || !editor.finishOpening()) throw Error('Open failed');
      const host = document.createElement('div'); document.body.append(host);
      const first = editor.renderThumbnail(0, host); const before = host.textContent; first(); host.replaceChildren();
      const second = editor.renderThumbnail(0, host); const after = host.textContent; second(); editor.destroy(); host.remove();
      return { before, after };
    }, [...source]);
    assert.ok(result.before.length > 0); assert.equal(result.after, result.before);
  } finally { await browser?.close(); await server.close(); }
});


test('rail paints wait for pointer and key bursts, then fill within a bounded frame slice', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}`);
    await page.evaluate(async () => {
      const { thumbnailQueue } = await import('/src/lib/presentation/thumbnail-queue.ts');
      window.railQueue = thumbnailQueue(); window.railQueue.activate(); window.railPaints = []; window.railFrame = 0;
      const tick = () => { window.railFrame++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    });
    await page.mouse.move(300, 300); await page.mouse.down();
    await page.evaluate(() => {
      for (let i = 0; i < 8; i++) window.railQueue.enqueue({}, () => window.railPaints.push({ frame: window.railFrame, at: performance.now() }), i);
      window.railIdleAt = null;
      window.railQueue.enqueue({}, () => { window.railIdleAt = performance.now(); }, 10000, 600);
    });
    await page.evaluate(() => new Promise(resolve => {
      let frames = 0; const tick = () => ++frames >= 20 ? resolve() : requestAnimationFrame(tick); requestAnimationFrame(tick);
    }));
    assert.equal(await page.evaluate(() => window.railPaints.length), 0, 'held pointer pauses pending work');
    await page.mouse.up(); await page.keyboard.type('typing burst', { delay: 40 });
    assert.equal(await page.evaluate(() => window.railPaints.length), 0, 'keys keep work queued');
    const releasedAt = await page.evaluate(() => performance.now());
    await page.waitForFunction(() => window.railPaints.length === 8);
    const paints = await page.evaluate(() => window.railPaints);
    await page.waitForFunction(() => window.railIdleAt !== null);
    assert.ok(await page.evaluate(start => window.railIdleAt - start >= 500, releasedAt), 'raster capture waits longer than visible SVG paints');
    await page.evaluate(() => window.railQueue.dispose());
    assert.ok(paints[0].at - releasedAt >= 90, 'work waits for the final key quiet period');
    assert.ok(new Set(paints.map(paint => paint.frame)).size > 1, 'queued previews leave frames for input between paint slices');
  } finally { await browser?.close(); await server.close(); }
});

test('worker package opening preserves bytes and refuses saving while another package is loading', async () => {
  const zip = await (await import('jszip')).default.loadAsync(await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url)));
  const opaque = Uint8Array.from({ length: 262144 }, (_, i) => (i * 73 + (i >> 7)) % 256);
  zip.file('ppt/media/opaque.bin', opaque);
  const source = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const result = await page.evaluate(async source => {
      const { createPptxEditor } = await import('/node_modules/@pptx-editor.dev/core/dist/editor.js');
      const { readZip, PPTX_ZIP_LIMITS } = await import('/node_modules/@pptx-editor.dev/core/dist/store.js');
      const { readPresentationZip, preloadPresentationBytes } = await import('/src/lib/presentation/open-worker.ts');
      const bytes = Uint8Array.from(source), referenceZip = readZip(bytes, PPTX_ZIP_LIMITS);
      preloadPresentationBytes(bytes);
      const workerZip = await readPresentationZip(bytes, PPTX_ZIP_LIMITS);
      if (!referenceZip.ok || !workerZip.ok) throw Error('Fixture rejected');
      const zipEqual = referenceZip.entries.size === workerZip.entries.size && [...referenceZip.entries].every(([name, content]) => {
        const actual = workerZip.entries.get(name); return actual?.length === content.length && actual.every((value, i) => value === content[i]);
      });
      const malformed = Uint8Array.of(1, 2, 3);
      const invalidEqual = JSON.stringify(await readPresentationZip(malformed, PPTX_ZIP_LIMITS)) === JSON.stringify(readZip(malformed, PPTX_ZIP_LIMITS));
      const small = { ...PPTX_ZIP_LIMITS, maxTotalBytes: 10 };
      const limitedEqual = JSON.stringify(await readPresentationZip(bytes, small)) === JSON.stringify(readZip(bytes, small));
      let hold = false, release, started;
      const gate = new Promise(resolve => { release = resolve; });
      const waiting = new Promise(resolve => { started = resolve; });
      const editor = createPptxEditor({ fixedMeasurer: true, readZip: async (bytes, limits) => {
        const result = await readPresentationZip(bytes, limits);
        if (hold) { started(); await gate; } return result;
      } });
      if (!(await editor.load(bytes)).ok || !editor.finishOpening()) throw Error('Initial open failed');
      const revision = editor.snapshot().revision; editor.warmThumbnailPictures(236);
      const warmReadOnly = editor.snapshot().revision === revision;
      hold = true;
      const opening = editor.load(bytes); await waiting;
      const refusedWhileLoading = editor.save() === null && editor.prepareSave() === null;
      release(); if (!(await opening).ok || !editor.finishOpening()) throw Error('Worker open failed');
      const expected = createPptxEditor({ fixedMeasurer: true });
      if (!(await expected.load(bytes)).ok || !expected.finishOpening()) throw Error('Reference open failed');
      const actual = editor.save(), native = expected.save();
      const saveEqual = actual.length === native.length && actual.every((value, i) => value === native[i]);
      editor.destroy(); expected.destroy();
      return { zipEqual, invalidEqual, limitedEqual, refusedWhileLoading, saveEqual, warmReadOnly, sourceIntact: bytes.length === source.length && bytes.every((value, i) => value === source[i]) };
    }, [...source]);
    assert.deepEqual(result, { zipEqual: true, invalidEqual: true, limitedEqual: true, refusedWhileLoading: true, saveEqual: true, warmReadOnly: true, sourceIntact: true });
  } finally { await browser?.close(); await server.close(); }
});

test('font paint identities reuse identical resources and isolate replacement bytes', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage(); await page.goto(`http://localhost:${server.httpServer.address().port}`);
    const result = await page.evaluate(async () => {
      const { initializeHarfBuzz, createHarfBuzzMeasurer } = await import('/node_modules/@pptx-editor.dev/core/dist/layout.js');
      await initializeHarfBuzz();
      const regular = new Uint8Array(await (await fetch('/src/assets/presentation-fonts/Carlito-Regular.ttf')).arrayBuffer());
      const bold = new Uint8Array(await (await fetch('/src/assets/presentation-fonts/Carlito-Bold.ttf')).arrayBuffer());
      const source = bytes => ({ family: 'Carlito', bold: false, italic: false, bytes });
      const first = createHarfBuzzMeasurer([source(regular)]);
      const reopened = createHarfBuzzMeasurer([source(regular.slice())]);
      const replaced = createHarfBuzzMeasurer([source(bold)]);
      const request = { family: 'Carlito', bold: false, italic: false };
      const face = first.resolve(request), again = reopened.resolve(request), replacement = replaced.resolve(request);
      return { reused: face.id === again.id, isolated: face.id !== replacement.id, width: [...first.advances(face, 'PowerPoint')], reopenedWidth: [...reopened.advances(again, 'PowerPoint')] };
    });
    assert.equal(result.reused, true, 'reopening identical fonts must reuse the native paint family');
    assert.equal(result.isolated, true, 'different font bytes must not alias a native paint family');
    assert.deepEqual(result.width, result.reopenedWidth);
  } finally { await browser?.close(); await server.close(); }
});
