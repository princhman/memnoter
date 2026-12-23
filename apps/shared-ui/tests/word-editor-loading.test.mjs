import { newDocument } from './support/new-document.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { browserHarness } from './support/browser.mjs';

// Unlike the general harness, start Vite without prewarming its optimizer:
// the Files route loads React before the lazy Word editor is discovered.
test('cold Files opens a converted .doc and a .docx without replacing React', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const legacy = (await readFile(new URL('./fixtures/doc-import/word97-sample.doc', import.meta.url))).toString('base64');
  const harness = browserHarness(import.meta.url);
  for (const first of ['doc', 'docx']) {
    const cacheDir = await mkdtemp(root + 'node_modules/.word-cold-');
    const server = await createServer({ root, cacheDir, server: { port: 0, strictPort: false, hmr: false, watch: null }, logLevel: 'error' });
    let browser;
    try {
      await server.listen(); browser = await harness.webkit.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.setDefaultTimeout(20000);
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(({ legacy }) => {
        const records = []; const content = {};
        window.installTestBridge({ tauri: { invoke: async (command, args) => {
          if (command.startsWith('plugin:')) return 1;
          if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
          if (command === 'list_documents') return structuredClone(records);
          if (command === 'pick_documents') return [{ Ok: { kind: 'legacy_doc', name: 'word97-sample.doc', base64: legacy } }];
          if (command === 'add_document_bytes') {
            const record = { id: 'imported', moduleId: 'module', moduleName: 'Notes', kind: 'docx', name: args.name, size: args.bytes.length, pageCount: null, createdAt: 0, available: true, contentId: 'v1' };
            records.push(record); content[record.id] = btoa(String.fromCharCode(...args.bytes)); return record;
          }
          if (command === 'read_document_content') return { contentId: 'v1', base64: content[args.id] };
          return [];
        } } });
      }, { legacy });
      await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
      if (first === 'doc') {
        await newDocument(page, 'Add files…');
        await page.getByText('word97-sample', { exact: true }).click();
      } else {
        await newDocument(page, 'New document');
      }
      await page.getByRole('toolbar', { name: 'Document formatting' }).waitFor();
      await page.waitForFunction(() => !!document.querySelector('.word-editor .layout-page') && !document.querySelector('.word-loading'));
      assert.deepEqual(errors, []);
    } finally { await browser?.close(); await server.close(); await rm(cacheDir, { recursive: true, force: true }); }
  }
});


test('Word shows a sealed first page before the complete layout without changing its line breaks', async () => {
  const zip = new JSZip();
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const body = Array.from({ length: 40 }, (_, index) => `<w:p><w:pPr>${index ? '<w:pageBreakBefore/>' : ''}</w:pPr><w:r><w:t>Page ${index + 1} opening text. ${'A paragraph with enough text to wrap over several measured lines. '.repeat(12)}</w:t></w:r></w:p>`).join('');
  zip.file('word/document.xml', `<w:document xmlns:w="${w}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`);
  const firstSource = await zip.generateAsync({ type: 'base64' });
  zip.file('word/document.xml', (await zip.file('word/document.xml').async('string')).replaceAll('opening text', 'refreshed text'));
  const refreshedSource = await zip.generateAsync({ type: 'base64' });
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.addInitScript(({ firstSource, refreshedSource }) => {
      const record = { id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Opening.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: 'v1' };
      window.openingRecord = record;
      window.openingLines = () => [...document.querySelectorAll('.layout-page:first-child .layout-line')].map(line => line.textContent);
      window.firstPageReceipts = [];
      const seen = new WeakSet();
      new MutationObserver(() => {
        const preview = document.querySelector('.word-loading-page > [inert]');
        if (!preview || seen.has(preview)) return;
        seen.add(preview);
        window.firstPageReceipts.push({
          pages: document.querySelectorAll('.layout-page').length,
          lines: window.openingLines(),
          pointerEvents: getComputedStyle(preview).pointerEvents,
          inert: preview.inert && document.querySelector('.word-engine').inert,
        });
      }).observe(document, { childList: true, subtree: true });
      window.installTestBridge({ tauri: { invoke: async command => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: record.contentId === 'v1' ? firstSource : refreshedSource };
        return [];
      } } });
    }, { firstSource, refreshedSource });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    for (let revision = 1; revision <= 2; revision++) {
      if (revision === 2) await page.evaluate(async () => {
        const { openWordDocument } = await import('/src/lib/word-document-session.ts');
        window.firstPageReceipts = [];
        window.openingRecord.contentId = 'v2';
        await openWordDocument(window.openingRecord).refresh(window.openingRecord);
      });
      await page.waitForFunction(() => window.firstPageReceipts.length > 0 && document.querySelectorAll('.layout-page').length === 40 && !document.querySelector('.word-loading'));
      const receipt = await page.evaluate(() => ({ first: window.firstPageReceipts.at(-1), final: window.openingLines() }));
      assert.equal(receipt.first.pages, 1, 'the first visible page does not wait for all page shells');
      assert.ok(receipt.first.lines.length > 1, 'the actual first page contains wrapped text');
      assert.equal(receipt.first.pointerEvents, 'none', 'the partial page remains read-only, including a refreshed open document');
      assert.equal(receipt.first.inert, true, 'the partial page also blocks keyboard focus');
      assert.deepEqual(receipt.first.lines, receipt.final, 'finishing the document preserves every first-page line break');
      assert.match(receipt.final.join(''), revision === 1 ? /opening text/ : /refreshed text/);
    }
  } finally { await browser?.close(); await server.close(); }
});
