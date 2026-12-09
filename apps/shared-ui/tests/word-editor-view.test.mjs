import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

async function documentBytes() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:color w:val="17365D"/></w:rPr><w:t>Authored navy title</w:t></w:r></w:p><w:p><w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t>Authored red text</w:t></w:r></w:p><w:p><w:ins w:id="51" w:author="You"><w:r><w:t>Suggested phrase</w:t></w:r></w:ins><w:del w:id="52" w:author="You"><w:r><w:delText>Old phrase</w:delText></w:r></w:del></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>'.replace('<w:sectPr>', Array.from({length:11},(_,i)=>`<w:p><w:r><w:br w:type="page"/><w:t>Printed page ${i+2}</w:t></w:r></w:p>`).join('') + '<w:sectPr>'));
  return zip.generateAsync({ type: 'base64' });
}
test('Word pages preserve colours, fit and print all pages; review changes persist across immediate close', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(20000); page.on('pageerror', error => console.error(error));
    await page.addInitScript(({ base64 }) => {
      let saves = 0;
      const stored = JSON.parse(localStorage.getItem("word-view-state") ?? "null");
      if (stored) base64 = stored.base64;
      const record = { id: 'word-view', moduleId: 'module', moduleName: 'Notes', name: 'Colours.docx', kind: 'docx', size: 100, pageCount: null, createdAt: 0, available: true, contentId: 'v1' };
      if (stored) record.contentId = stored.contentId;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [record];
        if (command === 'save_document_content') { saves++; base64 = args.bytesBase64; record.contentId = `saved-${saves}`; localStorage.setItem('word-view-state', JSON.stringify({base64, contentId:record.contentId})); return record; }
        if (command === 'publish_document') return record;
        if (command === 'read_document_content') return { contentId: record.contentId, base64 };
        return [];
      } } });
    }, { base64: await documentBytes() });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word-view`);
    await page.locator('.layout-page').first().waitFor().catch(async error => { console.error(await page.locator('body').innerText()); await page.screenshot({path:'/tmp/word-view-failed.png'}); throw error; });
    await page.waitForFunction(() => !document.querySelector('.word-loading'));
    const colours = () => page.locator('.layout-page').first().evaluate(element => [...element.querySelectorAll('[style*="--doc-run-color"]')].map(node => getComputedStyle(node).color));
    assert.deepEqual(await colours(), ['rgb(23, 54, 93)', 'rgb(192, 0, 0)']);
    await page.evaluate(() => document.documentElement.classList.add('dark')); await page.waitForTimeout(400);
    assert.deepEqual(await colours(), ['rgb(23, 54, 93)', 'rgb(192, 0, 0)']);
    await page.screenshot({ path: '/tmp/word-view-dark.png' });
    await page.locator('.word-editor').evaluate(element => { element.style.width = '420px'; element.style.flex = 'none'; }); await page.waitForTimeout(400);
    const fits = () => page.locator('.layout-page').first().evaluate(element => { const p = element.getBoundingClientRect(); const host = element.closest('.word-editor').getBoundingClientRect(); return p.left >= host.left && p.right <= host.right; });
    assert.equal(await fits(), true, 'whole page fits in a 420px pane');
    await page.getByRole('button', { name: /\d+%/ }).click(); await page.getByRole('menuitem', { name: '100%', exact: true }).click();
    await page.locator('.word-editor').evaluate(element => { element.style.width = '500px'; }); await page.waitForTimeout(300);
    assert.equal(await fits(), false, 'manual zoom sticks after resizing');
    await page.getByRole('button', { name: '100%', exact: true }).click(); await page.getByRole('menuitem', { name: 'Fit width', exact: true }).click(); await page.waitForTimeout(300);
    assert.equal(await fits(), true); await page.screenshot({ path: '/tmp/word-view-pane.png' });
    await page.getByRole('button', {name:'More',exact:true}).click();
    await page.getByRole('menuitem', {name:/Print/}).click();
    await page.locator('#word-print .layout-page').first().waitFor({state:'attached'});
    const pdf = await page.pdf({path:"/tmp/word-view-print.pdf",preferCSSPageSize:true,printBackground:true});
    const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const printed = await getDocument({data:new Uint8Array(pdf),useSystemFonts:true}).promise;
    assert.equal(printed.numPages, 12);
    assert.equal(printed.numPages, await page.locator('.word-editor .layout-page').count());
    assert.match((await (await printed.getPage(12)).getTextContent()).items.map(item=>item.str).join(' '), /Printed page 12/);
    const text = (await (await printed.getPage(1)).getTextContent()).items.map(item=>item.str).join(' ');
    assert.match(text,/Authored navy title/); assert.doesNotMatch(text,/Editing|Notes|Files|Layout/);
    await printed.destroy();
    await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
    await page.locator('#word-print').waitFor({state:'detached'});
    await page.locator('.word-editor').getByText('Authored navy title',{exact:true}).last().click();
    await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
    await page.getByRole('button', {name:'Insert',exact:true}).click();
    await page.getByRole('menuitem', {name:'Comment',exact:true}).click();
    const composer = page.locator('[data-testid="folio-comments"] textarea').first();
    await composer.waitFor(); assert.equal(await composer.evaluate(node=>node === document.activeElement), true);
    await composer.fill('Keep the navy title');
    await page.locator('[data-testid="folio-comments"]').getByRole('button',{name:'Comment',exact:true}).click();
    await page.locator('.docx-comment-card').getByText('Keep the navy title',{exact:true}).waitFor();
    await page.waitForFunction(()=>localStorage.getItem('word-view-state'));
    await page.reload(); await page.locator('.layout-page').first().waitFor();
    await page.getByRole('button',{name:'Comments and changes',exact:true}).click();
    await page.locator('.docx-comment-card').getByText('Keep the navy title',{exact:true}).waitFor();
    await page.locator('.word-editor').getByText('Authored navy title',{exact:true}).last().click();
    await page.getByRole('button',{name:'Changes (2)',exact:true}).click();
    await page.getByRole('complementary',{name:'Suggested changes'}).getByRole('button',{name:'Accept',exact:true}).first().click();
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.getByRole('button',{name:'Changes (2)',exact:true}).waitFor();
    await page.getByRole('complementary',{name:'Suggested changes'}).getByRole('button',{name:'Reject all',exact:true}).click();
    await page.getByRole('button',{name:/Changes \(/}).waitFor({state:'detached'});
    const card = page.locator('.docx-comment-card').first();
    const beforeEdit = await page.evaluate(()=>localStorage.getItem('word-view-state'));
    await card.getByRole('button', {name:'Edit',exact:true}).click();
    await card.getByRole('textbox',{name:'Edit comment'}).fill('Use the original navy');
    await card.getByRole('button',{name:'Save',exact:true}).click();
    await card.getByRole('textbox',{name:'Edit comment'}).waitFor({state:'detached'});
    await card.getByText('Use the original navy',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Files',exact:true}).first().click();
    await page.waitForFunction(before=>localStorage.getItem('word-view-state') !== before,beforeEdit);
    await page.waitForTimeout(1800);
    const savedReview = JSON.parse(await page.evaluate(()=>localStorage.getItem('word-view-state')));
    const reviewZip = await JSZip.loadAsync(savedReview.base64,{base64:true});
    assert.match(await reviewZip.file('word/comments.xml').async('string'), /Use the original navy/);

    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word-view`);
    await page.locator('.layout-page').first().waitFor();
    await page.getByRole('button',{name:'Comments and changes',exact:true}).click();
    await card.getByText('Use the original navy',{exact:true}).waitFor();
    await card.click(); await card.getByRole('button',{name:'Resolve',exact:true}).click();
    await page.getByRole('button',{name:/Resolved \(1\)/}).click();
    await page.getByRole('button',{name:'Reopen',exact:true}).click();
    await card.getByText('Use the original navy',{exact:true}).waitFor();
    await page.getByRole('button',{name:'More',exact:true}).click();
    await page.getByRole('menuitem',{name:'Find and replace',exact:true}).click();
    await page.locator('[data-testid="find-replace-dialog"] input').first().fill('Authored');
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="find-replace-dialog"]').waitFor({state:'detached'});
    await page.screenshot({path:'/tmp/word-view-comments.png'});
    await page.locator('.word-editor').getByText('Authored red text',{exact:true}).last().click({button:'right'});
    await page.locator('.docx-text-context-menu').waitFor();
    assert.match(await page.locator('.docx-text-context-menu').innerText(), /Copy/);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>localStorage.setItem('word-view-state',JSON.stringify({contentId:'broken',base64:btoa('not a word document')})));
    await page.reload();
    await page.getByRole('alert').getByText(/could not be opened/).waitFor();
    await page.getByRole('button',{name:'Back to notes',exact:true}).waitFor();



  } finally { await browser?.close(); await server.close(); }
});
