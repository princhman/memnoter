import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import JSZip from 'jszip';
import * as CFB from 'cfb';

test('legacy Word imports preserve content through the public worker API', async () => {
  const server = await createServer({ optimizeDeps: { include: ['jszip', 'cfb'] }, server: { port: 0, strictPort: false } });
  await server.listen();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    for (const name of ['styles', 'table', 'image', 'word97-sample']) {
      const bytes = await readFile(new URL(`./fixtures/doc-import/${name}.doc`, import.meta.url));
      const result = await page.evaluate(async input => {
        const { convertDocToDocx } = await import('/src/lib/doc-import/index.ts');
        const source = Uint8Array.from(input);
        const converted = await convertDocToDocx(source);
        return { bytes: Array.from(converted), inputLength: source.byteLength };
      }, Array.from(bytes));
      assert.equal(result.inputLength, bytes.length);
      const zip = await JSZip.loadAsync(Uint8Array.from(result.bytes));
      const xml = await zip.file('word/document.xml').async('string');
      const expected = await readFile(new URL(`./fixtures/doc-import/${name}.txt`, import.meta.url), 'utf8');
      const text = xml.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      for (const line of expected.split(/\r?\n/).filter(Boolean)) {
        assert.ok(text.includes(line.replace(/\t/g, '').replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))), `${name}: ${line}`);
      }
      if (name === 'table') assert.match(xml, /<w:tbl>/);
      if (name === 'image') {
        assert.match(xml, /<w:drawing>/);
        assert.ok(Object.keys(zip.files).some(path => path.startsWith('word/media/')));
      }
      if (name === 'styles') {
        assert.match(xml, /<w:pStyle w:val=/);
        assert.match(xml, /<w:rStyle w:val=/);
        assert.match(await zip.file('word/styles.xml').async('string'), /w:styleId="w97-/);
      }
    }
    const original = await readFile(new URL('./fixtures/doc-import/word97-sample.doc', import.meta.url));
    const changedHeader = (offset, value) => {
      const container = CFB.read(original, { type: 'buffer' });
      const word = CFB.find(container, 'WordDocument');
      word.content[offset] = value & 255;
      word.content[offset + 1] = value >> 8;
      return Array.from(CFB.write(container, { type: 'buffer' }));
    };
    const cases = [
      { bytes: Array.from(new TextEncoder().encode('not a Word file')), code: 'not-word' },
      { bytes: [80, 75, 3, 4, 0], code: 'not-word' },
      { bytes: Array.from(original.subarray(0, 100)), code: 'too-damaged' },
      { bytes: changedHeader(2, 0x65), code: 'pre-word-97' },
      { bytes: changedHeader(10, 0x100), code: 'password-protected' },
    ];
    for (const { bytes, code } of cases) {
      const failure = await page.evaluate(async input => {
        const { convertDocToDocx, DocImportError } = await import('/src/lib/doc-import/index.ts');
        try { await convertDocToDocx(Uint8Array.from(input)); }
        catch (error) { return { typed: error instanceof DocImportError, code: error.code, message: error.message }; }
      }, bytes);
      assert.equal(failure?.typed, true);
      assert.equal(failure.code, code);
      assert.ok(failure.message.endsWith('.'));
    }
  } finally {
    await browser.close();
    await server.close();
  }
});
