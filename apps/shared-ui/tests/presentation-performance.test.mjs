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
