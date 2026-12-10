import test from 'node:test';
import assert from 'node:assert/strict';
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
        await page.getByRole('button', { name: 'Add file', exact: true }).click();
        await page.getByText('word97-sample', { exact: true }).click();
      } else {
        await page.getByRole('button', { name: 'New document', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Word document', exact: true }).click();
      }
      await page.getByRole('toolbar', { name: 'Word formatting' }).waitFor();
      await page.waitForFunction(() => !!document.querySelector('.word-editor .layout-page') && !document.querySelector('.word-loading'));
      assert.deepEqual(errors, []);
    } finally { await browser?.close(); await server.close(); await rm(cacheDir, { recursive: true, force: true }); }
  }
});
