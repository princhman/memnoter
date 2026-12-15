import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const proof = await mkdtemp(join(tmpdir(), 'memnoter-toolbar-'));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'en-US' }); page.setDefaultTimeout(15000);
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
    await page.getByRole('toolbar', { name: 'Document formatting' }).waitFor().catch(async error => { console.error(await page.locator('body').innerText()); await page.screenshot({ path: join(proof, 'failure.png'), timeout: 3000 }); throw error; });
    const toolbar = page.getByRole('toolbar', { name: 'Document formatting' });
    const geometry = await toolbar.evaluate(element => ({ width: element.clientWidth, content: element.scrollWidth }));
    assert.ok(geometry.content <= geometry.width, `toolbar fits: ${JSON.stringify(geometry)}`);
    const line = page.locator('.word-editor .layout-page').getByText('Original paragraph', { exact: true }).last();
    const savedXml = async () => {
      const zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
      return zip.file('word/document.xml').async('string');
    };
    const change = async action => {
      const saves = await page.evaluate(() => window.wordFixture.saves);
      await action();
      await page.waitForFunction(saves => window.wordFixture.saves > saves, saves);
      return savedXml();
    };
    const closeWordCount = async () => {
      // Let the More menu finish restoring focus before dismissing its dialog.
      await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');
      await page.locator('[data-slot="dialog-content"]').waitFor({ state: 'detached' });
    };
    const selectFirst = async () => {
      await line.scrollIntoViewIfNeeded();
      // Resizing refits and recentres the page asynchronously. Locator clicks
      // wait for that geometry to settle before choosing the pointer position.
      await line.click();
      await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
      await page.keyboard.press('Home');
      await page.waitForFunction(() => window.getSelection()?.isCollapsed && window.getSelection()?.anchorOffset === 0);
      await page.keyboard.press('Shift+End');
      await page.waitForFunction(() => window.getSelection()?.toString() === 'Original paragraph');
    };
    const menuItem = label => page.getByRole('menuitem', {
      name: new RegExp('^' + RegExp.escape(label) + '(?: |$)'),
    });
    const clickTool = async name => {
      if (['Undo', 'Redo'].includes(name)) return page.getByRole('button', { name, exact: true }).click();
      if (['Increase font size', 'Decrease font size'].includes(name)) { await toolbar.getByRole('button', { name: 'Font size', exact: true }).click(); return menuItem(name).click(); }
      if (['Strikethrough', 'Subscript', 'Superscript'].includes(name)) {
        await toolbar.getByRole('button', { name: 'More formatting', exact: true }).click();
        return menuItem(name).click();
      }
      return toolbar.getByRole('button', { name, exact: true }).click();
    };
    const menu = async (name, item) => {
      await clickTool(name);
      if (name === 'Page' && ['Landscape', 'Portrait'].includes(item)) await page.getByRole('menuitem', { name: /^Orientation/ }).click();
      await menuItem(item).click();
    };
    await page.locator('.word-editor .layout-page').getByText('Separate words', { exact: true }).last().click();
    assert.equal(await toolbar.getByRole('button', { name: 'Paragraph style', exact: true }).innerText(), 'Normal text');
    await selectFirst();
    assert.match(await change(() => menu('Page', 'Landscape')), /w:w="15840" w:h="12240"/);
    assert.match(await change(() => menu('Page', 'Portrait')), /w:w="12240" w:h="15840"/);
    for (const [label, pattern] of [
      ['Bold', /<w:b\/>/], ['Italic', /<w:i\/>/], ['Underline', /<w:u /],
      ['Strikethrough', /<w:strike\/>/], ['Subscript', /w:val="subscript"/], ['Superscript', /w:val="superscript"/],
    ]) {
      assert.match(await change(() => clickTool(label)), pattern, label);
      assert.equal(await page.locator('.ProseMirror').evaluateAll(nodes => nodes.some(node => node === document.activeElement)), true, `${label} restores text focus`);
      assert.doesNotMatch(await change(() => clickTool('Undo')), pattern, `${label} undoes once`);
    }
    for (const [label, value] of [['Centre', 'center'], ['Right', 'right'], ['Justify', 'both'], ['Left', 'left']]) {
      assert.match(await change(() => menu('Align', label)), new RegExp(`w:val="${value}"`));
      await change(() => clickTool('Undo'));
    }
    for (const [label, pattern] of [['Space before paragraph', /w:before="120"/], ['Space after paragraph', /w:after="120"/], ['2', /w:line="480"/]]) {
      assert.match(await change(() => menu('Spacing', label)), pattern);
      assert.doesNotMatch(await change(() => clickTool('Undo')), pattern);
    }
    for (const label of ['Bullets', 'Numbering']) {
      assert.match(await change(() => clickTool(label)), /<w:numPr>/);
      assert.doesNotMatch(await change(() => clickTool('Undo')), /<w:numPr>/);
    }
    await clickTool('Link');
    await page.getByRole('textbox', { name: 'Link URL', exact: true }).fill('https://example.com/first');
    assert.match(await change(() => page.getByRole('button', { name: 'Apply link', exact: true }).click()), /<w:hyperlink /);
    await selectFirst();
    await clickTool('Link');
    assert.equal(await page.getByRole('textbox', { name: 'Link URL', exact: true }).inputValue(), 'https://example.com/first');
    await page.getByRole('textbox', { name: 'Link URL', exact: true }).fill('https://example.com/edited');
    await change(() => page.getByRole('button', { name: 'Apply link', exact: true }).click());
    await selectFirst();
    await clickTool('Link');
    assert.equal(await page.getByRole('textbox', { name: 'Link URL', exact: true }).inputValue(), 'https://example.com/edited');
    assert.doesNotMatch(await change(() => page.getByRole('button', { name: 'Remove link', exact: true }).click()), /<w:hyperlink /);
    assert.match(await change(() => menu('Spacing', 'Indent more')), /w:left="720"/);
    await change(() => menu('Spacing', 'Indent less'));
    await line.click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Word count', exact: true }).click();
    assert.equal(await page.getByRole('dialog').locator('dd').nth(1).innerText(), '4', 'paragraphs count as separate words');
    await closeWordCount();
    await selectFirst();
    await toolbar.getByRole('button', { name: 'Paragraph style', exact: true }).click();
    await menuItem('Heading 2').click();
    await toolbar.getByRole('button', { name: 'Font', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search fonts', exact: true }).fill('Times');
    await page.getByRole('menuitem', { name: 'Times New Roman', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search fonts', exact: true }).waitFor({ state: 'hidden' });
    await toolbar.getByRole('button', { name: 'Font', exact: true }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Search fonts', exact: true }).inputValue(), '', 'font search resets on reopen');
    await page.keyboard.press('Escape');
    await clickTool('Font size');
    const customSize = page.getByRole('spinbutton', { name: 'Custom font size', exact: true });
    await customSize.fill('18');
    assert.match(await change(() => page.keyboard.press('Enter')), /w:val="36"/);
    // The command restores editor focus; dismiss the menu in its own keyboard
    // scope and await closure before the next pointer interaction.
    await page.getByRole('menu').press('Escape');
    await customSize.waitFor({ state: 'hidden' });
    await toolbar.getByRole('button', { name: 'Text colour', exact: true }).click();
    await page.getByRole('button', { name: '#CC0000', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Bold', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Align', exact: true }).click();
    await menuItem('Centre').click();
    await page.waitForTimeout(2000);
    let zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    let xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:val="Heading2"/); assert.match(xml, /w:ascii="Times New Roman"/); assert.match(xml, /w:val="36"/); assert.match(xml, /w:val="CC0000"/); assert.match(xml, /<w:b(?:\s|\/|>)/); assert.match(xml, /w:val="center"/);
    assert.match(await change(() => clickTool('Increase font size')), /w:val="38"/);
    assert.match(await change(() => clickTool('Decrease font size')), /w:val="36"/);
    await page.keyboard.press('ArrowRight');
    await toolbar.getByRole('button', { name: 'Table', exact: true }).click();
    xml = await change(() => page.getByRole('button', { name: 'Insert 3 by 2 table', exact: true }).click());
    assert.equal((xml.match(/<w:tr>/g) ?? []).length, 2);
    assert.equal((xml.match(/<w:tc>/g) ?? []).length, 6);
    const tableXml = xml.match(/<w:tbl[ >][\s\S]*?<\/w:tbl>/)?.[0];
    assert.ok(tableXml); assert.doesNotMatch(tableXml, /w:color="CC0000"/);
    assert.match(tableXml, /w:color="000000"/);
    await page.getByRole('toolbar', { name: 'Table actions', exact: true }).waitFor();
    assert.match(await change(() => page.keyboard.type('First cell')), /First cell/);
    assert.doesNotMatch(await change(() => clickTool('Undo')), /First cell/);
    xml = await change(() => clickTool('Undo'));
    assert.doesNotMatch(xml, /<w:tbl[ >]/, 'insert table including borders is one undo step');
    // Wait for the restored table to save before measuring the next row edit.
    assert.match(await change(() => clickTool('Redo')), /<w:tbl[ >]/);
    await page.getByRole('toolbar', { name: 'Table actions', exact: true }).waitFor();
    const tableTools = page.getByRole('toolbar', { name: 'Table actions', exact: true });
    for (const [label, rows, cells] of [['Add row below', 3, 9], ['Add column right', 2, 8], ['Delete row', 1, 3], ['Delete column', 2, 4]]) {
      const xml = await change(() => tableTools.getByRole('button', { name: label, exact: true }).click());
      assert.equal((xml.match(/<w:tr>/g) ?? []).length, rows, label);
      assert.equal((xml.match(/<w:tc>/g) ?? []).length, cells, label);
      await change(() => clickTool('Undo'));
    }
    for (const [label, rows, cells] of [['Add row above', 3, 9], ['Add column left', 2, 8]]) {
      const xml = await change(async () => {
        await tableTools.getByRole('button', { name: label, exact: true }).click();
      });
      assert.equal((xml.match(/<w:tr>/g) ?? []).length, rows, label);
      assert.equal((xml.match(/<w:tc>/g) ?? []).length, cells, label);
      await change(() => clickTool('Undo'));
    }
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Word count', exact: true }).click();
    await page.getByRole('dialog').getByRole('heading', { name: 'Word count' }).waitFor();
    await closeWordCount();
    await page.getByRole('button', { name: 'Editing', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Viewing', exact: true }).click();
    assert.equal(await toolbar.getByRole('button', { name: 'Bold', exact: true }).isDisabled(), true);
    assert.equal(await toolbar.getByRole('button', { name: 'Image', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: 'Viewing', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Editing', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
    assert.equal(await toolbar.getByRole('button', { name: 'Bold', exact: true }).isEnabled(), true);
    for (const width of [1440, 1184, 420]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.classList.toggle('dark', theme === 'dark'); }, theme);
        await page.waitForTimeout(500);
        await toolbar.evaluate(element => { element.scrollLeft = 0; });
        const box = await toolbar.boundingBox(); assert.ok(box.height < 45, `single row at ${width}`);
        if (box.width >= 1180) assert.equal(await toolbar.evaluate(element => element.scrollWidth <= element.clientWidth), true, `all controls fit at ${width}`);
        await page.screenshot({ path: `${proof}/word-toolbar-${width}-${theme}.png` });
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await selectFirst();
    for (const name of ['Italic', 'Underline', 'Strikethrough', 'Subscript']) await change(() => clickTool(name)).catch(async error => { console.error(await page.locator('body').innerText()); throw error; });
    await toolbar.getByRole('button', { name: 'Highlight', exact: true }).click();
    await page.getByRole('button', { name: '#FFFF00', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Spacing', exact: true }).click();
    await page.getByRole('menuitem', { name: '1.5', exact: true }).click();
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /<w:i(?:\s|\/|>)/); assert.match(xml, /<w:u /); assert.match(xml, /<w:strike/);
    assert.match(xml, /w:val="subscript"/); assert.match(xml, /w:val="yellow"/); assert.match(xml, /w:line="360"/);
    await clickTool('Superscript');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
    const mod = await page.evaluate(() => /Mac/.test(navigator.platform + navigator.userAgent) ? 'Meta' : 'Control');
    await page.keyboard.press(mod + '+Shift+8');
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:val="superscript"/); assert.match(xml, /<w:numPr>/);
    await page.keyboard.press(mod + '+Alt+0');
    await page.keyboard.press(mod + '+r');
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:val="Normal"/); assert.match(xml, /w:val="right"/);
    await clickTool('Page');
    await page.getByRole('menuitem', { name: 'Page setup…', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Width (in)', { exact: true }).fill('8');
    await page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForTimeout(1800);
    zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /w:w="11520"/);
    const persisted = await savedXml();
    await page.getByRole('button', { name: 'Files', exact: true }).first().click();
    await page.getByRole('button', { name: 'Example Word', exact: true }).click();
    await page.getByRole('toolbar', { name: 'Document formatting' }).waitFor();
    assert.equal(await savedXml(), persisted, 'formatting and table survive close and reopen');
    await page.locator('.word-editor .layout-page').getByText('Original paragraph', { exact: true }).last().waitFor();
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); await rm(proof, { recursive: true, force: true }); }
});

test('Word opens at actual size on iPhone and keeps fit and formatting within reach', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ logLevel: 'error' });
  try {
    await server.listen();
    const browser = await harness.webkit.launch();
    const page = await browser.newPage({
      viewport: { width: 375, height: 667 },
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    });
    await page.addInitScript(base64 => {
      const record = { id: 'word', moduleId: null, name: 'Example.docx', kind: 'docx', size: 100, available: true, contentId: 'v1' };
      window.installTestBridge({ tauri: { invoke: async command => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'list_documents') return [record];
        if (command === 'read_document_content') return { contentId: record.contentId, base64 };
        return [];
      } } });
    }, await docx());
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    const editor = page.locator('.word-editor[data-word-ios]');
    const paragraph = editor.locator('.layout-page .layout-paragraph').filter({ hasText: 'Original paragraph' }).first();
    await paragraph.waitFor();
    await page.waitForFunction(() => document.querySelector('.word-engine')?.inert === false);
    const paintedWidth = () => paragraph.evaluate(element => element.getBoundingClientRect().width);
    const originalWidth = await paintedWidth();
    const paragraphLeft = await paragraph.evaluate(element => element.getBoundingClientRect().left);
    const editorLeft = await editor.evaluate(element => element.getBoundingClientRect().left);
    assert.ok(paragraphLeft >= editorLeft && paragraphLeft - editorLeft <= 24, 'the opening text is aligned inside the viewport');

    const dismiss = editor.getByRole('button', { name: 'Hide keyboard' });
    await paragraph.tap({ position: { x: 30, y: 10 } });
    await dismiss.waitFor({ timeout: 5000 });
    const row = editor.getByRole('toolbar', { name: 'Document formatting' });
    await row.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    assert.ok(await row.evaluate(el => el.scrollLeft > 0));
    const button = await dismiss.boundingBox();
    assert.ok(button.width >= 44 && button.x + button.width <= 375);
    await dismiss.tap();
    await dismiss.waitFor({ state: 'hidden', timeout: 3000 });
    assert.equal(await page.evaluate(() => document.activeElement.isContentEditable), false);
    await paragraph.tap({ position: { x: 30, y: 10 } });
    await dismiss.waitFor({ timeout: 5000 });
    await dismiss.tap();
    await row.evaluate(el => { el.scrollLeft = 0; });
    const zoom = editor.getByRole('button', { name: 'Zoom', exact: true });
    await zoom.tap();
    assert.equal(await page.getByLabel('Zoom level').textContent(), '100%');
    await page.getByRole('menuitem', { name: 'Fit width', exact: true }).tap();
    await page.waitForFunction(width => {
      const text = document.querySelector('.layout-page .layout-paragraph');
      return text && text.getBoundingClientRect().left >= 0 && window.innerWidth >= text.getBoundingClientRect().right && width > text.getBoundingClientRect().width;
    }, originalWidth);
    await zoom.tap();
    await page.getByRole('menuitem', { name: /^Actual size/ }).tap();
    await page.waitForFunction(width => {
      const text = document.querySelector('.layout-page .layout-paragraph');
      return text && Math.abs(text.getBoundingClientRect().width - width) < 1;
    }, originalWidth);

    const toolbar = editor.getByRole('toolbar', { name: 'Document formatting' });
    await toolbar.getByRole('button', { name: 'Insert', exact: true }).tap();
    await page.getByRole('menuitem', { name: /^Page break/ }).waitFor();
    assert.ok(await toolbar.evaluate(element => element.scrollLeft > 0), 'the action is reachable across the scrolling row');
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /^Page break/ }).waitFor({ state: 'hidden' });
    await toolbar.getByRole('button', { name: 'Table', exact: true }).tap();
    await page.getByLabel('Rows', { exact: true }).selectOption('2');
    await page.getByLabel('Columns', { exact: true }).selectOption('4');
    await page.getByRole('button', { name: 'Insert table', exact: true }).tap();
    await editor.locator('.layout-table .layout-table-cell').nth(7).waitFor();
    assert.equal(await editor.locator('.layout-table .layout-table-cell').count(), 8);
  } finally {
    await server.close();
  }
});
