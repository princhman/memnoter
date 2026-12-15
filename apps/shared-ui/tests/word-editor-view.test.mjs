import { newDocument } from './support/new-document.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserHarness } from './support/browser.mjs';

async function documentBytes() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:rPr><w:color w:val="17365D"/></w:rPr><w:t>Authored navy title</w:t></w:r></w:p><w:p><w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t>Authored red text</w:t></w:r></w:p><w:p><w:ins w:id="51" w:author="You"><w:r><w:t>Suggested phrase</w:t></w:r></w:ins><w:del w:id="52" w:author="You"><w:r><w:delText>Old phrase</w:delText></w:r></w:del></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>'.replace('<w:sectPr>', Array.from({length:11},(_,i)=>`<w:p><w:r><w:br w:type="page"/><w:t>Printed page ${i+2}</w:t></w:r></w:p>`).join('') + '<w:sectPr>'));
  return zip.generateAsync({ type: 'base64' });
}
test('Word pages preserve colours, fit and print all pages; review changes persist across immediate close', async () => {
  const proof = process.env.PROOF_DIR ?? await mkdtemp(join(tmpdir(), "word-view-"));
  console.info(`Screenshots: ${proof}`);
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen();
    // Playwright only exposes page.pdf() in headless Chromium.
    const requested = process.env.BROWSER;
    process.env.BROWSER = 'chromium';
    try { browser = await harness.webkit.launch(); }
    finally {
      if (requested === undefined) delete process.env.BROWSER;
      else process.env.BROWSER = requested;
    }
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
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        if (command === 'save_document_content') { saves++; base64 = args.bytesBase64; record.contentId = `saved-${saves}`; localStorage.setItem('word-view-state', JSON.stringify({base64, contentId:record.contentId})); return record; }
        if (command === 'publish_document') return record;
        if (command === 'read_document_content') return { contentId: record.contentId, base64 };
        return [];
      } } });
    }, { base64: await documentBytes() });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word-view`);
    await page.locator('.layout-page').first().waitFor().catch(async error => { console.error(await page.locator('body').innerText()); await page.screenshot({path:join(proof,"failed.png")}); throw error; });
    await page.waitForFunction(() => !document.querySelector('.word-loading'));
    const colours = () => page.locator('.layout-page').first().evaluate(element => [...element.querySelectorAll('[style*="--doc-run-color"]')].map(node => getComputedStyle(node).color));
    assert.deepEqual(await colours(), ['rgb(23, 54, 93)', 'rgb(192, 0, 0)']);
    assert.equal(await page.locator('.folio-outline').count(),0,'outline starts off');
    await page.getByRole('button',{name:'More',exact:true}).click();
    await page.getByRole('menuitem',{name:'Outline',exact:true}).click();
    await page.locator('.folio-outline').getByText('Authored navy title',{exact:true}).waitFor();
    assert.equal(await page.locator('.folio-outline--rail').count(),0,'one heading gets a readable panel');
    for (const theme of ['light','dark']) {
      await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme);
      await page.waitForTimeout(400);
      await page.screenshot({path:join(proof,`outline-${theme}.png`)});
    }
    await page.evaluate(()=>document.documentElement.classList.remove('dark'));
    await page.getByRole('button',{name:'More',exact:true}).click();
    await page.getByRole('menuitem',{name:'Outline',exact:true}).click();
    await page.waitForTimeout(400);
    await page.screenshot({path:join(proof,'light.png')});
    await page.evaluate(() => document.documentElement.classList.add('dark')); await page.waitForTimeout(400);
    assert.deepEqual(await colours(), ['rgb(23, 54, 93)', 'rgb(192, 0, 0)']);
    await page.screenshot({ path: join(proof, "dark.png") });
    await page.locator('.word-editor').evaluate(element => { element.style.width = '420px'; element.style.flex = 'none'; }); await page.waitForTimeout(400);
    const fits = () => page.locator('.layout-page').first().evaluate(element => { const p = element.getBoundingClientRect(); const host = element.closest('.word-editor').getBoundingClientRect(); return p.left >= host.left && p.right <= host.right; });
    assert.equal(await fits(), true, 'whole page fits in a 420px pane');
    await page.getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('menuitem', { name: /^Actual size(?: |$)/ }).click();
    await page.locator('.word-editor').evaluate(element => { element.style.width = '500px'; }); await page.waitForTimeout(300);
    assert.equal(await fits(), false, 'manual zoom sticks after resizing');
    await page.getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('menuitem', { name: 'Fit width', exact: true }).click(); await page.waitForTimeout(300);
    assert.equal(await fits(), true); await page.screenshot({ path: join(proof, "pane.png") });
    await page.getByRole('button', {name:'More',exact:true}).click();
    await page.getByRole('menuitem', {name:/Print/}).click();
    await page.locator('#word-print .layout-page').first().waitFor({state:'attached'});
    const pdf = await page.pdf({path:join(proof,"print.pdf"),preferCSSPageSize:true,printBackground:true});
    const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const printed = await getDocument({data:new Uint8Array(pdf),useSystemFonts:true}).promise;
    assert.equal(printed.numPages, 12);
    assert.equal(printed.numPages, await page.locator('.word-editor .layout-page').count());
    assert.match((await (await printed.getPage(12)).getTextContent()).items.map(item=>item.str).join(' '), /Printed page 12/);
    const text = (await (await printed.getPage(1)).getTextContent()).items.map(item=>item.str).join(' ');
    assert.match(text,/Authored navy title/); assert.doesNotMatch(text,/Editing|Notes|Files|Layout|Page/);
    await printed.destroy();
    await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
    await page.locator('#word-print').waitFor({state:'detached'});
    await page.locator('.word-editor').evaluate(element => {
      element.style.removeProperty('width');
      element.style.removeProperty('flex');
    });
    await page.locator('.word-editor .layout-page').getByText('Authored navy title',{exact:true}).last().click();
    await page.keyboard.press('Control+a');
    await page.getByRole('button', {name:'Insert',exact:true}).click();
    await page.getByRole('menuitem', {name:/^Comment(?: |$)/}).click();
    const composer = page.locator('[data-testid="folio-comments"] textarea').first();
    await composer.waitFor(); assert.equal(await composer.evaluate(node=>node === document.activeElement), true);
    await composer.fill('Keep the navy title');
    await page.locator('[data-testid="folio-comments"]').getByRole('button',{name:/^Comment(?: |$)/}).click();
    await page.locator('.docx-comment-card').getByText('Keep the navy title',{exact:true}).waitFor();
    await page.waitForFunction(()=>localStorage.getItem('word-view-state'));
    await page.reload(); await page.locator('.layout-page').first().waitFor();
    await page.getByRole('button',{name:'Comments and changes',exact:true}).click();
    await page.locator('.docx-comment-card').getByText('Keep the navy title',{exact:true}).waitFor();
    await page.locator('.word-editor .layout-page').getByText('Authored navy title',{exact:true}).last().click();
    await page.getByRole('button',{name:'Changes (2)',exact:true}).click();
    for (const theme of ['light','dark']) {
      await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme);
      await page.waitForTimeout(400);
      await page.screenshot({path:join(proof,`suggested-changes-${theme}.png`)});
    }
    await page.evaluate(()=>document.documentElement.classList.remove('dark'));
    await page.getByRole('complementary',{name:'Suggested changes'}).getByRole('button',{name:'Accept',exact:true}).first().click();
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.getByRole('button',{name:'Changes (2)',exact:true}).waitFor();
    await page.getByRole('complementary',{name:'Suggested changes'}).getByRole('button',{name:'Accept',exact:true}).first().click();
    await page.getByRole('button',{name:'Changes (1)',exact:true}).waitFor();
    const card = page.locator('.docx-comment-card').first();
    const beforeEdit = await page.evaluate(()=>localStorage.getItem('word-view-state'));
    if (!await card.getByRole('button', {name:'More options',exact:true}).isVisible()) await card.click();
    await card.getByRole('button', {name:'More options',exact:true}).click();
    await page.getByRole('menuitem', {name:'Edit',exact:true}).click();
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
    if (!await card.getByRole('textbox',{name:'Reply',exact:true}).isVisible()) await card.click();
    await card.getByRole('textbox',{name:'Reply',exact:true}).click();
    const beforeReply = await page.evaluate(()=>localStorage.getItem('word-view-state'));
    await card.getByRole('textbox',{name:'Reply',exact:true}).fill('A reply to edit');
    await card.getByRole('button',{name:'Reply',exact:true}).click();
    const reply = card.locator('.word-comment-reply');
    await reply.getByText('A reply to edit',{exact:true}).waitFor();
    // Reply controls must stay in the sidebar, outside the editor's text DOM.
    await page.waitForFunction(() => {
      const saved = JSON.parse(localStorage.getItem('word-view-state') ?? 'null');
      return saved && !document.querySelector('.word-editor [contenteditable=true] button');
    });
    assert.equal(await page.getByText("This change couldn't be made.", {exact:true}).count(), 0);
    await page.getByRole('button',{name:'Files',exact:true}).first().click();
    await page.waitForFunction(before=>localStorage.getItem('word-view-state') !== before, beforeReply);
    const replied = await JSZip.loadAsync(JSON.parse(await page.evaluate(()=>localStorage.getItem('word-view-state'))).base64,{base64:true});
    assert.match(await replied.file('word/comments.xml').async('string'), /A reply to edit/);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word-view`);
    await page.locator('.layout-page').first().waitFor();
    await page.getByRole('button',{name:'Comments and changes',exact:true}).click();
    await card.getByText('Use the original navy',{exact:true}).waitFor();
    if (!await reply.getByText('A reply to edit',{exact:true}).isVisible()) await card.click();
    await reply.getByText('A reply to edit',{exact:true}).waitFor();
    await reply.getByRole('button',{name:'Reply options'}).click();
    await page.getByRole('menuitem',{name:'Edit',exact:true}).click();
    await reply.getByRole('textbox',{name:'Edit comment'}).fill('');
    await reply.getByRole('textbox',{name:'Edit comment'}).pressSequentially('Edited reply',{delay:5});
    await reply.getByRole('button',{name:'Save',exact:true}).click();
    await reply.getByText('Edited reply',{exact:true}).waitFor();
    await reply.getByRole('button',{name:'Reply options'}).click();
    await page.getByRole('menuitem',{name:'Delete',exact:true}).click();
    await reply.waitFor({state:'detached'});
    assert.equal(await page.getByText('Saving document…',{exact:true}).count(),0,'normal autosave stays quiet');
    await page.getByRole('button',{name:'More',exact:true}).click();
    await page.getByRole('menuitem',{name:/^Find and replace(?: |$)/}).click();
    await page.getByRole('textbox', {name:'Find',exact:true}).fill('Authored');
    await page.getByRole('textbox', { name: 'Find', exact: true }).press('Escape');
    await page.getByRole('textbox', {name:'Find',exact:true}).waitFor({state:'detached'});
    await page.screenshot({path:join(proof, "comments.png")});
    await page.locator('.word-editor .layout-page').getByText('Authored red text',{exact:true}).last().click({button:'right'});
    await page.locator('[data-editor-context-menu]').waitFor();
    await page.locator('[data-editor-context-menu]').getByRole('button', { name: 'Copy', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Open beside note',exact:true}).click();
    const pane = page.getByRole('complementary',{name:'Files',exact:true});
    await pane.locator('.layout-page').first().waitFor();
    const separator = page.getByRole('separator',{name:'Resize files panel'});
    const bounds = await separator.boundingBox();
    const paneBounds = await pane.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100);
    await page.mouse.down();
    await page.mouse.move(paneBounds.x + paneBounds.width - 420, bounds.y + 100, {steps:12});
    await page.mouse.up();
    await page.waitForTimeout(500);
    assert.ok(Math.abs((await pane.boundingBox()).width - 420) < 8);
    // Narrow panes put zoom in the portalled More menu.
    await pane.getByRole('button', {name:'More', exact:true}).click();
    const zoomMenu = page.getByRole('menu').filter({ has: page.getByLabel('Zoom level', {exact:true}) });
    const paneZoom = Number((await zoomMenu.getByLabel('Zoom level', {exact:true}).innerText()).replace('%',''));
    await page.keyboard.press('Escape');
    await zoomMenu.waitFor({state:'detached'});
    assert.ok(paneZoom >= 60 && paneZoom <= 67,'pane fits text rather than empty page margins');
    await page.waitForFunction(()=>{const root=document.querySelector('.word-editor [data-folio-scroll]');return root && root.scrollWidth>root.clientWidth && root.scrollLeft>0;});
    await pane.locator('[data-folio-scroll]').first().evaluate(root=>{root.scrollTop=0;root.dispatchEvent(new Event('scroll'));});
    for (const theme of ['light','dark']) {
      await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme);
      await page.waitForTimeout(400);
      await page.screenshot({path:join(proof,`real-pane-${theme}.png`)});
      const widthBefore = (await pane.locator('.layout-page').first().boundingBox()).width;
      await pane.getByRole('button',{name:'Comments and changes',exact:true}).click();
      await page.locator('[data-testid="folio-comments"]').waitFor();
      assert.equal(await page.locator('.folio-panel-scrim').evaluate(scrim=>getComputedStyle(scrim).backgroundColor),'rgba(0, 0, 0, 0)');
      await page.waitForTimeout(400);
      assert.ok(Math.abs((await pane.locator('.layout-page').first().boundingBox()).width-widthBefore)<2, 'drawer keeps page width');
      await page.screenshot({path:join(proof,`real-pane-comments-${theme}.png`)});
      await pane.getByRole('button',{name:'Comments and changes',exact:true}).click();
      await page.locator('[data-testid="folio-comments"]').waitFor({state:'detached'});
    }
    await pane.locator('[data-folio-scroll]').first().evaluate(root => {root.scrollTop=650;root.dispatchEvent(new Event('scroll'));});
    await pane.getByRole('button',{name:'Open full screen',exact:true}).click();
    await page.locator('.layout-page').first().waitFor();
    await page.waitForTimeout(500);
    assert.ok(await page.locator('.word-editor [data-folio-scroll]').first().evaluate(root=>root.scrollTop)>500,'reopen restores scroll position');
    await page.evaluate(()=>localStorage.setItem('word-view-state',JSON.stringify({contentId:'broken',base64:btoa('not a word document')})));
    await page.reload();
    await page.getByRole('alert').getByText(/could not be opened/).waitFor();
    await page.getByRole('button',{name:'Back to notes',exact:true}).waitFor();



  } finally { await browser?.close(); await server.close(); }
});

test('Files creates a Normal 11pt document, focuses its caret and persists a breadcrumb rename and typing', async () => {
  const proof = process.env.PROOF_DIR ?? await mkdtemp(join(tmpdir(), "word-new-"));
  console.info(`New document screenshots: ${proof}`);
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(20000);
    await page.addInitScript(() => {
      let record = null; let base64 = ''; let saves = 0;
      window.installTestBridge({tauri:{invoke:async(command,args)=>{
        if(command.startsWith('plugin:'))return 1;
        if(command==='modules')return [{id:'module',name:'Notes'}];
        if(command==='get_content')return {state:[],updates:[],files:[]};
        if(command==='list_documents')return record ? [{...record}] : [];
        if(command==='add_document_bytes'){
          base64=btoa(String.fromCharCode(...args.bytes));
          record={id:'new-word',moduleId:'module',moduleName:'Notes',kind:'docx',name:args.name,size:args.bytes.length,pageCount:null,createdAt:0,available:true,contentId:'new'};
          return {...record};
        }
        if(command==='read_document_content')return {contentId:record.contentId,base64};
        if(command==='rename_document'){record.name=args.name;return;}
        if(command==='save_document_content'){base64=args.bytesBase64;record.contentId=`saved-${++saves}`;window.savedNewDocument=base64;return {...record};}
        if(command==='publish_document')return {...record};
        return [];
      }}});
    });
    await page.route('**/src/assets/blank.docx', route => route.abort('failed'));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await newDocument(page, 'New Word document');
    await page.waitForFunction(()=>!document.querySelector('.word-loading') && !!document.querySelector('.word-editor .layout-page'));
    await page.getByRole('button',{name:'Rename document',exact:true}).getByText('Untitled document',{exact:true}).waitFor();
    assert.match(await page.getByRole('button',{name:'Paragraph style',exact:true}).innerText(),/Normal text/);
    assert.equal(await page.getByRole('button',{name:'Font size',exact:true}).innerText(),'11');
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('contenteditable')),'true','typing starts in the document');
    await page.locator('[data-testid="caret"]').first().waitFor();
    assert.match(await page.locator('[data-testid="caret"]').first().evaluate(caret=>getComputedStyle(caret).animationName),/caret-blink/);
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>document.documentElement.classList.toggle('dark',theme==='dark'),theme);await page.waitForTimeout(400);
      await page.screenshot({path:join(proof,`new-document-${theme}.png`)});
    }
    await page.getByRole('button',{name:'Rename document',exact:true}).click();
    await page.getByRole('dialog').getByRole('textbox',{name:'Name',exact:true}).fill('Study notes');
    await page.getByRole('dialog').getByRole('button',{name:'Rename',exact:true}).click();
    await page.getByRole('button',{name:'Rename document',exact:true}).getByText('Study notes',{exact:true}).waitFor();
    await page.locator('.word-editor [contenteditable=true]').first().focus();
    await page.keyboard.type('Remember this document.',{delay:15});
    await page.locator('.layout-page').getByText('Remember this document.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Files',exact:true}).first().click();
    await page.waitForFunction(()=>window.savedNewDocument);
    const saved = await JSZip.loadAsync(await page.evaluate(()=>window.savedNewDocument),{base64:true});
    assert.match(await saved.file('word/document.xml').async('string'),/Remember this document/);
    await page.getByRole('button',{name:/^Study notes(?: |$)/}).click();
    await page.locator('.layout-page').getByText('Remember this document.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Open full screen',exact:true}).click();
    await page.getByRole('button',{name:'Rename document',exact:true}).getByTitle('Study notes',{exact:true}).waitFor();
    await page.screenshot({path:join(proof,'renamed-document-reopened.png')});

    // Both create menus in the side pane must leave the main note in place.
    for (const menu of ['toolbar', 'context']) {
      await page.evaluate(() => localStorage.setItem('pdf-pane:module', JSON.stringify({ open: true, active: null, width: 620 })));
      await page.goto(`http://localhost:${server.httpServer.address().port}/module`);
      const note = page.locator('[data-pdf-note="module"]');
      await note.locator('.tiptap[contenteditable=true]').waitFor();
      if (menu === 'toolbar') await newDocument(page, 'New Word document');
      else {
        await note.locator('[data-file-browser]').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'New Word document', exact: true }).click();
      }
      const editor = note.locator('.word-editor');
      await editor.locator('.layout-page').first().waitFor();
      await page.waitForFunction(() => document.activeElement?.closest('.word-editor [contenteditable=true]'));
      await page.keyboard.type('Beside the note');
      await editor.locator('.layout-page').getByText('Beside the note', { exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname.replace(/\/$/, ''), '/module');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('pdf-pane:module')).active), 'new-word');
    }
  } finally { await browser?.close(); await server.close(); }
});

test('pending Word saves stay quiet and failed saves show a retry', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const clockStart = new Date('2026-01-01T12:00:00Z');
    await page.clock.install({ time: clockStart });
    await page.addInitScript(() => window.installTestBridge({ tauri: { invoke: async command => command.startsWith('plugin:') ? 1 : [] } }));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await page.getByRole('button', { name: 'Files', exact: true }).first().waitFor();
    await page.clock.pauseAt(new Date(clockStart.getTime() + 60_000));
    const setStatus = async value => {
      await page.evaluate(async value => {
        const { wordDocumentSaveStatusStore } = await import('/src/lib/word-document-session.ts');
        wordDocumentSaveStatusStore.setState(() => value);
      }, value);
      await page.clock.runFor(32);
    };
    await setStatus({ pending: 1, failing: false, lastError: null });
    await page.clock.fastForward(16_000);
    assert.equal(await page.getByText('Saving document…', { exact: true }).count(), 0);
    const attemptStartedAt = await page.evaluate(() => Date.now());
    await setStatus({ pending: 1, failing: false, lastError: null, attemptStartedAt });
    await page.clock.fastForward(attemptStartedAt + 14_999 - await page.evaluate(() => Date.now()));
    assert.equal(await page.getByText('Saving document…', { exact: true }).count(), 0);
    await page.clock.runFor(32);
    await page.getByText('Saving document…', { exact: true }).waitFor();
    await setStatus({ pending: 1, failing: true, lastError: 'Disk is full', attemptStartedAt: null });
    await page.getByText('Document not saved', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
    await setStatus({ pending: 0, failing: false, lastError: null });
    await page.clock.fastForward(1000);
    await page.getByText('Document not saved', { exact: true }).waitFor({ state: 'detached' });
  } finally { await browser?.close(); await server.close(); }
});

test('typing survives a delayed stale list receipt after two Word saves', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.addInitScript(({ base64 }) => {
      let saves = 0;
      const record = { id: 'word-stale', moduleId: 'module', moduleName: 'Notes', name: 'Typing.docx', kind: 'docx', size: 100, pageCount: null, createdAt: 0, available: true, contentId: 'base' };
      window.wordRecord = record;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        if (command === 'read_document_content') {
          if (window.delayWordRead) { window.wordReadStarted = true; await new Promise(resolve => { window.releaseWordRead = resolve; }); }
          return { contentId: record.contentId, base64 };
        }
        if (command === 'save_document_content') { base64 = args.bytesBase64; record.contentId = `saved-${++saves}`; record.name = `Typing revision ${saves}.docx`; window.wordSavedBytes = base64; return { ...record }; }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    }, { base64: await documentBytes() });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word-stale`);
    await page.locator('.layout-page').first().waitFor();
    await page.waitForFunction(() => !document.querySelector('.word-loading'));
    const flush = () => page.evaluate(async () => {
      const { openWordDocument } = await import('/src/lib/word-document-session.ts');
      return openWordDocument(window.wordRecord).flush(true);
    });
    await page.locator('.layout-page').getByText('Authored navy title', { exact: true }).last().click();
    await page.waitForFunction(() => {
      const selection = window.getSelection();
      return selection?.anchorNode?.parentElement?.closest('[contenteditable=true]')?.textContent.includes('Authored navy title');
    });
    await page.keyboard.press('End');
    await page.keyboard.type(' first save', { delay: 15 });
    assert.equal(await flush(), true);
    await page.keyboard.type(' second save', { delay: 15 });
    assert.equal(await flush(), true);
    // Wait until React has rendered the latest list receipt before sending the
    // older one; otherwise its batched updates can coalesce saved-2 away.
    await page.getByRole('button', { name: 'Rename document', exact: true }).getByTitle('Typing revision 2', { exact: true }).waitFor();
    await page.evaluate(async () => {
      window.delayWordRead = true;
      const { queryClient } = await import('/src/lib/query-client.ts');
      queryClient.setQueriesData({ queryKey: ['documents'] }, [{ ...window.wordRecord, contentId: 'saved-1' }]);
    });
    await page.waitForFunction(() => window.wordReadStarted);
    await page.keyboard.type(' retained typing', { delay: 20 });
    await page.evaluate(() => { window.delayWordRead = false; window.releaseWordRead(); });
    await flush();
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.wordSavedBytes), { base64: true });
    assert.match(await saved.file('word/document.xml').async('string'), /first save second save retained typing/);
  } finally { await browser?.close(); await server.close(); }
});
