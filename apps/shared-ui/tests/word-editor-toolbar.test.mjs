import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

async function docx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Original paragraph</w:t></w:r></w:p><w:p><w:r><w:t>Separate words</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:style></w:styles>');
  return zip.generateAsync({ type: 'base64' });
}
test('Word toolbar preserves selection, saves formatting and stays in one row', async () => {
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
    await page.getByRole('toolbar', { name: 'Word formatting' }).waitFor().catch(async error => { console.error(await page.locator('body').innerText()); await page.screenshot({ path: '/tmp/word-toolbar-failure.png', timeout: 3000 }); throw error; });
    const toolbar = page.getByRole('toolbar', { name: 'Word formatting' });
    const line = page.locator('.word-editor').getByText('Original paragraph', { exact: true }).last();
    await line.click(); await page.waitForTimeout(200);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Word count', exact: true }).click();
    assert.equal(await page.getByRole('dialog').locator('dd').nth(1).innerText(), '4', 'paragraphs count as separate words');
    await page.keyboard.press('Escape');
    await line.click(); await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End');
    await toolbar.getByRole('button', { name: 'Paragraph style', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Heading 2', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Font', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search fonts', exact: true }).fill('Times');
    await page.getByRole('menuitem', { name: 'Times New Roman', exact: true }).click();
    await toolbar.getByRole('spinbutton', { name: 'Font size', exact: true }).fill('18');
    await page.keyboard.press('Enter');
    await toolbar.getByRole('button', { name: 'Text colour', exact: true }).click();
    await page.getByRole('button', { name: '#CC0000', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Bold', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Alignment', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Centre', exact: true }).click();
    await page.waitForTimeout(2000);
    let zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    let xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:val="Heading2"/); assert.match(xml, /w:ascii="Times New Roman"/); assert.match(xml, /w:val="36"/); assert.match(xml, /w:val="CC0000"/); assert.match(xml, /<w:b(?:\s|\/|>)/); assert.match(xml, /w:val="center"/);
    await page.keyboard.press('ArrowRight');
    await toolbar.getByRole('button', { name: 'Table', exact: true }).click();
    await page.getByRole('button', { name: 'Insert 3 by 2 table', exact: true }).click();
    await page.waitForTimeout(2000);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.equal((xml.match(/<w:tr>/g) ?? []).length, 2);
    assert.equal((xml.match(/<w:tc>/g) ?? []).length, 6);
    const tableXml = xml.match(/<w:tbl[ >][\s\S]*?<\/w:tbl>/)?.[0];
    assert.ok(tableXml); assert.doesNotMatch(tableXml, /w:color="CC0000"/);
    assert.match(tableXml, /w:color="000000"/);
    await page.getByRole('toolbar', { name: 'Table editing', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Editing', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Viewing', exact: true }).click();
    assert.equal(await toolbar.getByRole('button', { name: 'Bold', exact: true }).isDisabled(), true);
    assert.equal(await toolbar.getByRole('button', { name: 'Image', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: 'Viewing', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Editing', exact: true }).click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Word count', exact: true }).click();
    await page.getByRole('dialog').getByRole('heading', { name: 'Word count' }).waitFor();
    await page.keyboard.press('Escape');
    for (const width of [1440, 1180, 420]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.classList.toggle('dark', theme === 'dark'); }, theme);
        await page.waitForTimeout(500);
        await toolbar.evaluate(element => { element.scrollLeft = 0; });
        const box = await toolbar.boundingBox(); assert.ok(box.height < 45, `single row at ${width}`);
        await page.screenshot({ path: `/tmp/word-toolbar-${width}-${theme}.png` });
        for (const name of ['Paragraph style', 'Font', 'Text colour', 'Highlight', 'Table', 'Alignment', 'Line spacing', 'Insert', 'Layout']) {
          await toolbar.getByRole('button', { name, exact: true }).click();
          await page.waitForTimeout(150);
          await page.screenshot({ path: `/tmp/word-toolbar-${width}-${theme}-${name.replaceAll(' ', '-')}.png` });
          await page.keyboard.press('Escape');
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('.word-editor').getByText('Original paragraph', { exact: true }).last().click();
    await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End');
    for (const name of ['Italic', 'Underline', 'Strikethrough', 'Subscript']) await toolbar.getByRole('button', { name, exact: true }).click();
    await toolbar.getByRole('button', { name: 'Highlight', exact: true }).click();
    await page.getByRole('button', { name: '#FFFF00', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Line spacing', exact: true }).click();
    await page.getByRole('menuitem', { name: '1.5', exact: true }).click();
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /<w:i(?:\s|\/|>)/); assert.match(xml, /<w:u /); assert.match(xml, /<w:strike/);
    assert.match(xml, /w:val="subscript"/); assert.match(xml, /w:val="yellow"/); assert.match(xml, /w:line="360"/);
    await toolbar.getByRole('button', { name: 'Superscript', exact: true }).click();
    await page.keyboard.press('Control+Shift+8');
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:val="superscript"/); assert.match(xml, /<w:numPr>/);
    await page.keyboard.press('Control+Alt+0');
    await page.keyboard.press('Control+r');
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:val="Normal"/); assert.match(xml, /w:val="right"/);
    await toolbar.getByRole('button', { name: 'Layout', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Page setup', exact: true }).click();
    await page.getByRole('dialog').getByLabel(/Width \(/).fill('8');
    await page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:w="11520"/);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});
