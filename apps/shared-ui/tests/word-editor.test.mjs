import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

async function docx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Original paragraph</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({ type: 'base64' });
}
test('Word edits persist and stale saves retain a conflicted copy', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error(error.message); }); 
    await page.addInitScript(({ base64 }) => {
      const record = { id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Example.docx', kind: 'docx', size: 100, pageCount: null, createdAt: 0, available: true, contentId: 'v1' };
      const state = JSON.parse(localStorage.getItem('word-fixture') ?? 'null') ?? { record, base64, copies: [], saves: 0, publishes: 0 };
      const persist = () => localStorage.setItem('word-fixture', JSON.stringify(state)); window.wordFixture = state;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return structuredClone([state.record, ...state.copies]);
        if (command === 'read_document_content') return { contentId: state.record.contentId, base64: state.base64 };
        if (command === 'save_document_content') {
          if (args.expectedContentId !== state.record.contentId) throw new Error('STALE_DOCUMENT_CONTENT');
          state.saves++; state.base64 = args.bytesBase64; state.record.contentId = `save-${state.saves}`; persist(); return { ...state.record };
        }
        if (command === 'publish_document') { state.publishes++; state.record.contentId = `publish-${state.publishes}`; persist(); return { ...state.record }; }
        if (command === 'add_document_bytes') { const copy = { ...record, id: 'copy', name: args.name, bytes: args.bytes }; state.copies.push(copy); persist(); return copy; }
        return [];
      } } });
    }, { base64: await docx() });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    await page.getByRole('toolbar', { name: 'Word formatting' }).waitFor();
    const line = page.locator('.word-editor').getByText('Original paragraph', { exact: true }).last(); await line.click(); await page.waitForTimeout(200); await page.keyboard.press('Control+Home'); await page.waitForTimeout(100);
    await page.keyboard.type('First ', { delay: 15 }); await page.getByRole('button', { name: 'Bold', exact: true }).click();
    await page.keyboard.type('Bold ', { delay: 15 }); await page.keyboard.press('Control+b'); await page.keyboard.type('Plain ', { delay: 15 });
    await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.textContent.includes('First Bold Plain Original'));
    await page.getByRole('button', { name: 'Table', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: /Insert/ }).click();
    await page.locator('.word-editor table').first().waitFor(); await page.locator('.word-editor [contenteditable=true]').first().focus(); await page.keyboard.press('Control+End');
    await page.getByRole('button', { name: 'Insert', exact: true }).click(); await page.getByRole('menuitem', { name: 'Page break', exact: true }).click();
    await page.waitForTimeout(200); await page.keyboard.type('Next page', { delay: 20 }); await page.waitForFunction(() => window.wordFixture.saves >= 1); await page.waitForTimeout(1800);
    const zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true }); const xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /First /); assert.match(xml, /<w:b/); assert.match(xml, /<w:tbl/); assert.match(xml, /w:type="page"/); assert.match(xml, /Next page/);
    await page.screenshot({path:'/tmp/word-light.png'});
    await page.reload(); await page.locator('.word-editor').getByText('Plain Original paragraph', { exact: true }).last().click(); await page.waitForTimeout(200); await page.keyboard.press('Control+Home'); await page.waitForTimeout(100);
    await page.evaluate(() => { window.wordFixture.record.contentId = 'remote-version'; }); await page.keyboard.type('Local conflict ', { delay: 20 });
    await page.waitForFunction(() => window.wordFixture.copies.length === 1);
    const copy = await page.evaluate(() => window.wordFixture.copies[0]); assert.equal(copy.name, 'Example (conflicted copy).docx');
    const conflict = await JSZip.loadAsync(new Uint8Array(copy.bytes)); assert.match(await conflict.file('word/document.xml').async('string'), /Local conflict/);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});
