import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mkdtemp } from 'node:fs/promises';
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
test('Word objects save and undo through table and image controls', async () => {
  const proof = await mkdtemp(join(tmpdir(), 'memnoter-toolbar-'));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' }); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error(error.stack ?? error.message); });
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
    const savedXml = async () => (await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true })).file('word/document.xml').async('string');
    const change = async action => {
      const saves = await page.evaluate(() => window.wordFixture.saves);
      await action();
      await page.waitForFunction(saves => window.wordFixture.saves > saves, saves);
      await page.locator('.ProseMirror:focus').waitFor({ state: 'attached' });
      const xml = await savedXml();
      assert.match(xml, /Original paragraph/, 'object actions preserve surrounding paragraphs');
      assert.match(xml, /Separate words/, 'object actions preserve the paragraph before the table');
      return xml;
    };
    const clickTool = name => (['Undo', 'Redo'].includes(name) ? page : toolbar).getByRole('button', { name, exact: true }).click();
    await page.locator('.word-editor .layout-page').getByText('Separate words', { exact: true }).last().click();
    await page.keyboard.press('End');
    await clickTool('Table');
    await change(() => page.getByRole('button', { name: 'Insert 3 by 2 table', exact: true }).click());

    const tableTools = page.getByRole('toolbar', { name: 'Table actions', exact: true });
    const more = async label => {
      await page.locator('[data-slot=dropdown-menu-content]').waitFor({ state: 'detached' });
      await tableTools.getByRole('button', { name: 'More table options', exact: true }).click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
    };
    for (const [label, rows, cells] of [
      ['Add row below', 3, 9], ['Add row above', 3, 9],
      ['Add column right', 2, 8], ['Add column left', 2, 8],
      ['Delete row', 1, 3], ['Delete column', 2, 4],
    ]) {
      const xml = await change(() => tableTools.getByRole('button', { name: label, exact: true }).click());
      assert.equal((xml.match(/<w:tr>/g) ?? []).length, rows, label);
      assert.equal((xml.match(/<w:tc>/g) ?? []).length, cells, label);
      await change(() => clickTool('Undo'));
      assert.equal(await page.locator('.ProseMirror').evaluateAll(nodes => nodes.includes(document.activeElement)), true, label + ' restores focus');
    }
    for (const [label, pattern] of [['Repeat header row', /<w:tblHeader/]]) {
      assert.match(await change(() => more(label)), pattern);
      assert.doesNotMatch(await change(() => clickTool('Undo')), pattern);
    }
    await more('Cell shading');
    assert.match(await change(() => page.getByRole('button', { name: '#FFFF00', exact: true }).click()), /w:fill="FFFF00"/);
    await more('Cell shading');
    assert.doesNotMatch(await change(() => page.getByRole('button', { name: 'None', exact: true }).click()), /w:fill="FFFF00"/);
    await more('Table properties');

    await page.getByRole('dialog').getByRole('combobox').nth(0).selectOption('pct');
    await page.getByRole('dialog').getByRole('spinbutton').fill('2500');
    await page.getByRole('dialog').getByRole('combobox').nth(1).selectOption('center');
    assert.match(await change(() => page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click()), /w:jc w:val="center"/);
    await more('Table properties');
    assert.equal(await page.getByRole('dialog').getByRole('spinbutton').inputValue(), '2500', 'reopened table properties retains width');
    await page.keyboard.press('Escape');
    await change(() => clickTool('Undo'));
    const firstCell = page.locator('.layout-table-cell').nth(0);
    const fourthCell = page.locator('.layout-table-cell').nth(4);
    const a = await firstCell.boundingBox(), b = await fourthCell.boundingBox();
    await page.mouse.move(a.x + 10, a.y + 10); await page.mouse.down();
    await page.mouse.move(b.x + b.width - 20, b.y + 12, { steps: 15 }); await page.mouse.up();
    await tableTools.locator('button[aria-label="Merge cells"]:enabled').waitFor();
    assert.equal(await tableTools.getByRole('button', { name: 'Merge cells', exact: true }).isEnabled(), true, '2x2 drag selects cells');
    assert.match(await change(() => tableTools.getByRole('button', { name: 'Merge cells', exact: true }).click()), /w:gridSpan w:val="2"/);
    await change(() => tableTools.getByRole('button', { name: 'Split cell', exact: true }).click());
    const resize = await page.locator('.layout-table-resize-handle').first().boundingBox();
    const beforeResize = await savedXml();
    await change(async () => {
      await page.mouse.move(resize.x + 3, resize.y + 12); await page.mouse.down();
      await page.mouse.move(resize.x - 27, resize.y + 12, { steps: 12 }); await page.mouse.up();
    });
    assert.notEqual(await savedXml(), beforeResize, 'column drag saves widths');
    await change(() => tableTools.getByRole('button', { name: 'Align right', exact: true }).click());
    const grid = page.locator('.layout-table').first();
    const aligned = await grid.boundingBox();
    await change(async () => {
      await page.mouse.move(aligned.x + 1, aligned.y + 12);
      await page.mouse.down();
      await page.mouse.move(aligned.x - 14, aligned.y + 12, { steps: 5 });
      const live = await grid.boundingBox();
      assert.ok(Math.abs(live.width - aligned.width - 15) < 2);
      assert.ok(Math.abs(live.x + live.width - aligned.x - aligned.width) < 2);
      await page.mouse.up();
    });
    const resized = await grid.boundingBox();
    assert.ok(Math.abs(resized.width - aligned.width - 15) < 2);
    await change(async () => {
      await page.mouse.move(resized.x + 30, resized.y + resized.height - 1);
      await page.mouse.down();
      await page.mouse.move(resized.x + 30, resized.y + resized.height + 19, { steps: 5 });
      assert.ok(Math.abs((await grid.boundingBox()).height - resized.height - 20) < 2);
      await page.mouse.up();
    });
    assert.ok(Math.abs((await grid.boundingBox()).height - resized.height - 20) < 2);
    for (let i = 0; i < 3; i++) await change(() => clickTool('Undo'));
    await change(() => clickTool('Undo'));
    await change(() => more('Distribute columns'));
    for (const label of ['Remove borders', 'Outside borders', 'All borders']) {
      const startCell = await page.locator('.layout-table-cell').first().boundingBox();
      const endCell = await page.locator('.layout-table-cell').last().boundingBox();
      await page.mouse.move(startCell.x + 10, startCell.y + 10); await page.mouse.down();
      await page.mouse.move(endCell.x + endCell.width - 20, endCell.y + 10, { steps: 12 }); await page.mouse.up();
      // Wait for the drag selection to reach the toolbar before opening its menu.
      await tableTools.locator('button[aria-label="Merge cells"]:enabled').waitFor();
      await more('Table borders');
      const xml = await change(() => page.getByRole('menuitem', { name: label, exact: true }).click());
      assert.match(xml, label === 'Remove borders' ? /w:val="(?:nil|none)"/ : /w:val="single"/, label);
    }
    await more('Border colour');
    assert.match(await change(() => page.getByRole('button', { name: '#CC0000', exact: true }).click()), /w:color="CC0000"/);
    await page.locator('.layout-table-cell').first().click({ position: { x: 15, y: 10 } });
    await change(() => page.keyboard.type('cell one'));
    await page.keyboard.press('Tab');
    await change(() => page.keyboard.type('cell two'));
    assert.match(await savedXml(), /cell two/);
    await page.keyboard.press('Shift+Tab');
    await change(() => page.keyboard.type(' previous'));
    assert.match(await savedXml(), /cell one previous/);
    assert.match(await change(() => clickTool('Bullets')), /<w:numPr>/);
    await change(() => clickTool('Undo'));
    await page.locator('.layout-table-cell').last().click({ position: { x: 15, y: 10 } });
    const rowsBeforeTab = (await savedXml()).match(/<w:tr>/g).length;
    await change(() => page.keyboard.press('Tab'));
    assert.equal((await savedXml()).match(/<w:tr>/g).length, rowsBeforeTab + 1);
    await change(() => clickTool('Undo'));
    await page.screenshot({ path: join(proof, 'table.png') });
    const tablePersisted = await savedXml();
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await page.getByText('Example', { exact: true }).click();
    await page.locator('.layout-table-cell').first().waitFor();
    assert.equal(await savedXml(), tablePersisted, 'table contents and properties survive close and reopen');
    await page.locator('.layout-table-cell').first().click({position:{x:15,y:10}});
    await change(() => tableTools.getByRole('button', { name: 'Delete table', exact: true }).click());
    const png = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 4000; canvas.height = 2000;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ec7063'; ctx.fillRect(0, 0, 4000, 2000);
      return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');
    const chooseImage = async (file, button = 'Image') => {
      let trigger;
      if (button === 'Replace image') {
        await imageTools.click();
        trigger = page.getByRole('menuitem', { name: button, exact: true });
      } else {
        const toolbar = page.getByRole('toolbar', { name: 'Document formatting' });
        trigger = toolbar.getByRole('button', { name: 'Image', exact: true });
        if (!await trigger.isVisible()) {
          await toolbar.getByRole('button', { name: 'Insert', exact: true }).click();
          trigger = page.getByRole('menuitem', { name: /^Image(?: |$)/ });
        }
      }
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
      await chooser.setFiles(file);
    };
    await change(() => chooseImage({ name: 'test.png', mimeType: 'image/png', buffer: png }));

    await page.locator('.layout-page img').first().click();
    const imageTools = page.getByRole('button', { name: 'Image actions', exact: true });
    const imageMenu = async label => {
      await imageTools.click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      if (label !== 'Text wrapping') await page.locator('[data-slot=dropdown-menu-content]').waitFor({ state: 'detached' });
    };
    await imageTools.waitFor();
    assert.ok(await page.locator('.layout-page img').first().evaluate(img => img.clientWidth <= 624));
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      const handle = await page.locator(`[data-handle="${corner}"]`).boundingBox();
      assert.ok(handle, corner + ' resize handle visible');
      await change(async () => {
        await page.mouse.move(handle.x + 5, handle.y + 5); await page.mouse.down();
        await page.mouse.move(handle.x + (corner.includes('w') ? 25 : -15), handle.y + (corner.includes('n') ? 15 : -5), { steps: 10 }); await page.mouse.up();
      });
      const size = await page.locator('.layout-page img').first().evaluate(img => ({ w: img.clientWidth, h: img.clientHeight }));
      assert.ok(Math.abs(size.w / size.h - 2) < .04, corner + ' preserves ratio');
      await change(() => clickTool('Undo'));
    }
    const cornerLimit = await page.locator('[data-handle="se"]').boundingBox();
    await page.mouse.move(cornerLimit.x + 5, cornerLimit.y + 5); await page.mouse.down();
    await page.mouse.move(cornerLimit.x + 205, cornerLimit.y + 105, { steps: 12 }); await page.mouse.up();
    await page.screenshot({ path: join(proof, 'resize-limit.png') });
    assert.ok(await page.locator('.layout-page img').first().evaluate(img => img.clientWidth <= 624), 'corner resize stops at text width');
    assert.equal(await page.getByText("This change couldn't be made.", { exact: true }).count(), 0, 'clamping a resize is a harmless no-op');
    for (const [label, pattern] of [['Wrap text', /<wp:wrapSquare/], ['Top and bottom', /<wp:wrapTopAndBottom/], ['Behind text', /behindDoc="1"/], ['In front of text', /behindDoc="0"/]]) {
      await imageMenu('Text wrapping');
      assert.match(await change(() => page.getByRole('menuitem', { name: label, exact: true }).click()), pattern, label);
      assert.match(await change(() => clickTool('Undo')), /<wp:inline/);
    }
    await imageMenu('Size');
    await page.getByRole('spinbutton', { name: 'Width (px)', exact: true }).fill('240');
    await page.getByRole('spinbutton', { name: 'Height (px)', exact: true }).fill('120');
    assert.match(await change(() => page.getByRole('button', { name: 'Apply', exact: true }).click()), /cx="2286000" cy="1143000"/);
    await change(() => clickTool('Undo'));
    await imageMenu('Alt text and title');
    await page.getByRole('dialog').getByRole('textbox').first().fill('Example image');
    assert.match(await change(() => page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click()), /descr="Example image"/);
    const persisted = await savedXml();
    await page.goto(`http://localhost:${server.httpServer.address().port}/files`);
    await page.getByText('Example', { exact: true }).click();
    await toolbar.waitFor();
    assert.equal(await savedXml(), persisted);
    await page.locator('.layout-page img').first().click();
    await imageTools.waitFor();


    const jpeg = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 150;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#3498db'; ctx.fillRect(0, 0, 300, 150);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }), 'base64');
    await change(() => chooseImage({ name: 'replacement.jpg', mimeType: 'image/jpeg', buffer: jpeg }, 'Replace image'));
    assert.equal(await page.locator('.layout-page img').count(), 1, 'replacement keeps one image');
    await change(() => clickTool('Undo'));
    await page.keyboard.press('ArrowRight');
    await change(() => chooseImage({ name: 'second.jpg', mimeType: 'image/jpeg', buffer: jpeg }));
    assert.equal(await page.locator('.layout-page img').count(), 2);
    await change(() => clickTool('Undo'));
    assert.equal(await page.locator('.layout-page img').count(), 1);
    await change(() => clickTool('Redo'));
    await page.keyboard.press('ArrowRight');
    await change(() => chooseImage({ name: 'third.jpg', mimeType: 'image/jpeg', buffer: jpeg }));
    assert.equal(await page.locator('.layout-page img').count(), 3);
    await change(() => clickTool('Undo'));
    await change(() => clickTool('Undo'));
    assert.equal(await page.locator('.layout-page img').count(), 1);
    await change(() => clickTool('Redo'));
    await change(() => clickTool('Redo'));
    assert.equal(await page.locator('.layout-page img').count(), 3);
    await page.locator('.layout-page img').last().click();
    assert.match(await change(() => page.keyboard.press('Backspace')), /<w:drawing>/);
    assert.equal(await page.locator('.layout-page img').count(), 2);
    const zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    assert.equal(Object.keys(zip.files).filter(name => name.startsWith('word/media/') && name.endsWith('.png')).length, 1, 'resizing and formatting do not duplicate the large photo');
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(proof, 'objects.png') });
    console.log('PROOF', proof);
  } finally { await browser?.close(); await server.close(); }
});
