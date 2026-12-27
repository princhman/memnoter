import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserHarness } from './support/browser.mjs';

// Word and browser shortcuts use Command on macOS, Control elsewhere.
const nativeModifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function docx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Original paragraph</w:t></w:r></w:p><w:p><w:r><w:t>Separate words</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:style></w:styles>');
  return zip.generateAsync({ type: 'base64' });
}
describe('Word text controls save OOXML', { concurrency: false }, () => {
    let proof, server, browser, page, toolbar;
    before(async () => {
      proof = process.env.PROOF_DIR ?? await mkdtemp(join(tmpdir(), 'memnoter-word-text-'));
      const harness = browserHarness(import.meta.url);
      server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
      await server.listen();
      const requestedBrowser = process.env.BROWSER;
      process.env.BROWSER = 'chromium';
      try {
        browser = await harness.webkit.launch();
      } finally {
        if (requestedBrowser === undefined) delete process.env.BROWSER;
        else process.env.BROWSER = requestedBrowser;
      }
    }, { timeout: 120_000 });
    after(async () => {
      console.log('Word text proof:', proof);
      await server?.close();
    }, { timeout: 30_000 });

    const open = async () => {
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(30_000);
    await page.addInitScript(({ base64 }) => {
      const record = { id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Example.docx', kind: 'docx', size: 100, pageCount: null, createdAt: 0, available: true, contentId: 'v1' };
      const state = JSON.parse(localStorage.getItem('word-fixture') ?? 'null') ?? { record, base64, copies: [], saves: 0, publishes: 0 };
      const persist = () => localStorage.setItem('word-fixture', JSON.stringify(state)); window.wordFixture = state;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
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

    };
    const menuItem = label => page.getByRole('menuitem', {
      name: new RegExp('^' + RegExp.escape(label) + '(?: (?:Ctrl[+]|⌘).+)?$'),
    });
    const tool = async name => {
      if (['Undo', 'Redo'].includes(name)) return page.getByRole('button', { name, exact: true }).click();
      if (['Bullet styles', 'Number styles', 'Checklist'].includes(name)) {
        await toolbar.getByRole('button', { name: 'List options', exact: true }).click();
        return menuItem(name).click();
      }
      return toolbar.getByRole('button', { name, exact: true }).click();
    };
    const menu = async (name, item) => {
      await tool(name);
      if (name === 'Page') {
        if (['Landscape', 'Portrait'].includes(item)) await page.getByRole('menuitem', { name: /^Orientation/ }).click();
        if (item === 'Narrow margins') { await page.getByRole('menuitem', { name: /^Margins/ }).click(); item = 'Narrow'; }
        if (item.endsWith(' columns')) await page.getByRole('menuitem', { name: /^Columns/ }).click();
      }
      if (item.startsWith('Section break (')) {
        await page.getByRole('menuitem', { name: 'Section break', exact: true }).click();
        item = item.includes('continuous') ? 'Continuous' : 'Next page';
      }
      await menuItem(item).click();
    };
    const parts = async () => JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    const xml = async () => (await parts()).file('word/document.xml').async('string');
    const saved = async action => { const before = await page.evaluate(() => window.wordFixture.saves); await action(); await page.waitForFunction(before => window.wordFixture.saves > before, before, { timeout: 5000 }); return xml(); };
    const start = async (select = false) => {
      const line = page.locator('.word-editor .layout-page').getByText('Original paragraph', { exact: true }).last();
      const box = await line.boundingBox(); assert.ok(box);
      await page.mouse.click(box.x + 1, box.y + box.height / 2);
      await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
      await page.keyboard.press('Home');
      if (select) { await page.keyboard.press('Shift+End'); await page.waitForFunction(() => window.getSelection()?.toString() === 'Original paragraph'); }
    };
    const scenario = (name, fn) => {
      if (process.env.WORD_SCENARIO && !name.includes(process.env.WORD_SCENARIO)) return;
      test(name, { timeout: 120_000 }, async () => {
        await page?.close();
        await open();
        toolbar = page.getByRole('toolbar', { name: 'Document formatting' });
        await start();
        try {
          await fn();
          if (new URL(page.url()).pathname === '/files/word') {
            await page.getByRole('button', { name: 'Files', exact: true }).first().click();
            const persisted = await xml();
            await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
            await toolbar.waitFor();
            assert.equal(await xml(), persisted);
          }
        } catch (error) {
          console.error(name, error.message, await page.locator('body').innerText());
          throw error;
        } finally {
          await page.screenshot({ path: join(proof, name.replaceAll(/[^a-z0-9]/gi, '-') + '.png') });
        }
      });
    };
    scenario('native composition after typing across formatting runs', async () => {
      await page.keyboard.type('Latin ');
      await page.keyboard.press(`${nativeModifier}+b`); await page.keyboard.type('run'); await page.keyboard.press(`${nativeModifier}+b`);
      await page.keyboard.type(' ');
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
      await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
      await saved(() => cdp.send('Input.insertText', { text: '日本' }));
      const text = await page.locator('.word-editor [contenteditable=true]').first().textContent();
      assert.ok(text.startsWith('Latin run 日本Original paragraph'), text);
      await page.reload(); await toolbar.waitFor();
      assert.ok((await page.locator('.word-editor [contenteditable=true]').first().textContent()).startsWith('Latin run 日本Original paragraph'));
    });
    scenario('native composition in empty paragraphs after Enter and Backspace', async () => {
      const cdp = await page.context().newCDPSession(page);
      await page.keyboard.press('Control+End'); await page.keyboard.press('Enter');
      await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
      await saved(() => cdp.send('Input.insertText', { text: '日本' }));
      await page.keyboard.press('Enter'); await page.keyboard.press('Backspace'); await page.keyboard.press('Enter');
      await cdp.send('Input.imeSetComposition', { text: 'ご', selectionStart: 1, selectionEnd: 1 });
      const xml = await saved(() => cdp.send('Input.insertText', { text: '語' }));
      const paragraphs = await page.evaluate(xml => [...new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p')].map(p => p.textContent), xml);
      assert.deepEqual(paragraphs, ['Original paragraph', 'Separate words', '日本', '語']);
      await page.reload(); await toolbar.waitFor();
      await page.locator('.layout-page').getByText('日本', { exact: true }).waitFor();
      await page.locator('.layout-page').getByText('語', { exact: true }).waitFor();
    });
    scenario('lists nesting and exit', async () => {
      await start(true); assert.match(await saved(() => tool('Bullets')), /<w:numPr>/);
      for (let level = 1; level <= 3; level++) assert.match(await saved(() => page.keyboard.press('Tab')), new RegExp('w:ilvl w:val="' + level + '"'));
      for (let level = 2; level >= 0; level--) assert.match(await saved(() => page.keyboard.press('Shift+Tab')), new RegExp('w:ilvl w:val="' + level + '"'));
      await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
      assert.match(await saved(() => page.keyboard.type('Outside list')), /Outside list/);
      await start(); assert.doesNotMatch(await saved(() => page.keyboard.press('Backspace')), /<w:numPr>/);
    });
    for (const [kind, preset, markers, formats, rendered] of [
      ['Bullet styles', 'Bullets \u2022 ○ ■', ['\u2022', '○', '■'], ['bullet'], '■'],
      ['Bullet styles', 'Dash bullets', ['–'], ['bullet'], '–'],
      ['Bullet styles', 'Arrow bullets', ['➔'], ['bullet'], '➔'],
      ['Number styles', '1. a. i.', ['%1.', '%2.', '%3.'], ['decimal', 'lowerLetter', 'lowerRoman'], 'i.'],
      ['Number styles', '1) a) i)', ['%1)', '%2)', '%3)'], ['decimal', 'lowerLetter', 'lowerRoman'], 'i)'],
      ['Number styles', 'A. 1. a.', ['%1.', '%2.', '%3.'], ['upperLetter', 'decimal', 'lowerLetter'], 'a.'],
      ['Number styles', 'I. A. 1.', ['%1.', '%2.', '%3.'], ['upperRoman', 'upperLetter', 'decimal'], '1.'],
      ['Number styles', '1. 1.1 1.1.1', ['%1', '%1.%2', '%1.%2.%3'], ['decimal'], '1.1.1'],
    ]) scenario('list preset ' + preset, async () => {
      const before = await xml();
      const applied = await saved(async () => { await tool(kind); await page.getByRole('menuitem', { name: preset, exact: true }).waitFor(); if (preset === 'Bullets \u2022 ○ ■' || preset === '1. a. i.') { await page.getByRole('menu').last().evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished))); await page.screenshot({ path: join(proof, kind.replaceAll(' ', '-') + '.png') }); } await page.getByRole('menuitem', { name: preset, exact: true }).click(); }); assert.match(applied, /<w:numPr>/);
      const numbering = await (await parts()).file('word/numbering.xml').async('string');
      assert.equal((numbering.match(/<w:lvl w:ilvl=/g) ?? []).length, 9);
      for (const marker of markers) assert.ok(numbering.includes(`w:val="${marker}"`), numbering);
      const levels = numbering.match(/<w:lvl\b[^>]*>[\s\S]*?<\/w:lvl>/g); assert.equal(levels.length, 9);
      for (let level = 0; level < 9; level++) assert.ok(levels[level].includes(`<w:numFmt w:val="${formats[level % formats.length]}"`), levels[level]);
      assert.equal(await saved(() => tool('Undo')), before);
      await saved(() => tool('Redo'));
      for (let level = 1; level <= 2; level++) assert.match(await saved(() => page.keyboard.press('Tab')), new RegExp('w:ilvl w:val="' + level + '"'));
      assert.equal((await page.locator('.layout-list-marker').first().innerText()).trim(), rendered);
      await page.reload(); await toolbar.waitFor();
      assert.equal(await (await parts()).file('word/numbering.xml').async('string'), numbering);
    });
    scenario('list preset changes existing list together preserving levels', async () => {
      await tool('Bullets'); await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.type('Nested item'); await saved(() => page.keyboard.press('Tab'));
      const before = await xml();
      const value = await saved(() => menu('Number styles', '1) a) i)'));
      assert.equal((value.match(/<w:numPr>/g) ?? []).length, 2);
      assert.match(value, /w:ilvl w:val="1"/);
      const ids = [...value.matchAll(/<w:numId w:val="(\d+)"/g)].map(match => match[1]); assert.equal(new Set(ids).size, 1);
      assert.equal(await saved(() => tool('Undo')), before);
    });
    scenario('checklist click enter undo and reopen', async () => {
      await saved(() => tool('Checklist'));
      const unchecked = await xml();
      const first = page.locator('.layout-page [role=checkbox]').first(); await first.waitFor();
      await saved(() => first.click());
      await page.locator('.layout-page [role=checkbox][aria-checked=true]').waitFor();
      assert.equal(await saved(() => tool('Undo')), unchecked);
      await saved(() => tool('Redo'));
      await start(); await page.keyboard.press('End'); await page.keyboard.press('Enter'); await saved(() => page.keyboard.type('Next task'));
      assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=true]').count(), 1);
      assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=false]').count(), 1);
      const persisted = await xml();
      const numbering = await (await parts()).file('word/numbering.xml').async('string'); assert.match(numbering, /w:val="☐"/); assert.match(numbering, /w:val="☑"/);
      await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), persisted);
      // The toolbar can be ready before the reopened document has painted.
      await page.locator('.layout-page [role=checkbox][aria-checked=true]').waitFor();
      assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=true]').count(), 1);
      await saved(() => page.locator('.layout-page [role=checkbox][aria-checked=false]').click());
      assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=true]').count(), 2);
    });
    scenario('numbering selected paragraphs restart continue', async () => {
      await page.keyboard.press('Control+Shift+End'); assert.equal(((await saved(() => tool('Numbering'))).match(/<w:numPr>/g) ?? []).length, 2);
      await page.keyboard.press('ArrowRight'); await page.keyboard.press('Control+End'); await saved(() => menu('List options', 'Restart numbering'));
      await menu('List options', 'Continue numbering');
    });
    for (const trigger of ['1. ', '- ']) scenario('autoformat ' + trigger, async () => assert.match(await saved(() => page.keyboard.type(trigger)), /<w:numPr>/));
    scenario('clipboard plain rich and unformatted', async () => {
      await page.evaluate(() => navigator.clipboard.writeText('Plain clipboard')); assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+v`)), /Plain clipboard/);
      await page.keyboard.press('Enter');
      await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<h2>Rich heading</h2><p><strong>Bold paste</strong> <a href="https://example.com">Link paste</a></p><ul><li>List paste</li></ul>'], { type: 'text/html' }), 'text/plain': new Blob(['Rich plain'], { type: 'text/plain' }) })]));
      const rich = await saved(() => page.keyboard.press(`${nativeModifier}+v`)); assert.match(rich, /<w:b[ />]/); assert.match(rich, /<w:hyperlink /); assert.match(rich, /<w:numPr>/);
      await page.keyboard.press('Control+End'); assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+Shift+v`)), /Rich plain/);
      await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End'); await page.keyboard.press(`${nativeModifier}+c`); await page.keyboard.press('Control+End'); assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+v`)), /Original paragraph/);
    });
    for (const [name, html, pattern] of [
      ['heading', '<h2>First heading</h2><p>Following body</p>', /<w:outlineLvl w:val="1"/],
      ['Google Docs heading', '<b id="docs-internal-guid-example" style="font-weight:normal"><h2>First heading</h2><p>Following body</p></b>', /<w:outlineLvl w:val="1"/],
      ['Word heading paragraph', '<p class="MsoHeading2">First heading</p><p class="MsoNormal">Following body</p>', /<w:outlineLvl w:val="1"/],
      ['Word heading', '<h2 class="MsoHeading2">First heading</h2><p class="MsoNormal">Following body</p>', /<w:outlineLvl w:val="1"/],
      ['list', '<ul><li>First item</li><li>Second item</li></ul>', /<w:numPr>/],
      ['table with styled tail', '<table><tr><td>First cell</td></tr></table><h2>Following heading</h2>', /<w:tbl>/],
      ['table', '<table><tr><td>First cell</td><td>Second cell</td></tr></table><p>Following body</p>', /<w:tbl>/],
    ]) scenario('paste first block ' + name, async () => {
      await start(true); await saved(() => page.keyboard.press('Backspace'));
      const before = await xml();
      await page.evaluate(html => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob(['Fallback'], { type: 'text/plain' }) })]), html);
      const pasted = await saved(() => page.keyboard.press(`${nativeModifier}+v`));
      assert.match(pasted, pattern);
      if (!name.startsWith('table')) assert.match(pasted.slice(0, pasted.indexOf('</w:p>')), pattern);
      if (name.includes('heading')) assert.match(pasted.slice(0, pasted.indexOf('</w:p>')), /w:val="Heading2"/);
      if (html.includes('Following heading')) {
        const following = (pasted.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) ?? []).find(paragraph => paragraph.includes('Following heading'));
        assert.ok(following); assert.match(following, /w:val="Heading2"/);
      }
      if (html.includes('Following body')) {
        const following = (pasted.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) ?? []).find(paragraph => paragraph.includes('Following body'));
        assert.ok(following); assert.doesNotMatch(following, /w:val="Heading2"|<w:outlineLvl|<w:numPr>/);
      }
      assert.equal(await saved(() => tool('Undo')), before);
      await saved(() => tool('Redo'));
      await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), pasted);
    });
    scenario('paste heading merges into nonempty paragraph', async () => {
      await start();
      await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<h2>First heading</h2><p>Following body</p>'], { type: 'text/html' }), 'text/plain': new Blob(['Fallback'], { type: 'text/plain' }) })]));
      const pasted = await saved(() => page.keyboard.press(`${nativeModifier}+v`));
      assert.doesNotMatch(pasted.slice(0, pasted.indexOf('</w:p>')), /<w:outlineLvl|w:val="Heading2"/);
      assert.match(pasted, /First heading/); assert.match(pasted, /Original paragraph/);
    });
    scenario('clipboard between Memnoter note and Word', async () => {
      const origin = `http://localhost:${server.httpServer.address().port}`;
      await page.goto(`${origin}/module`);
      const note = page.locator('.tiptap[contenteditable="true"]'); await note.waitFor(); await note.click(); await page.keyboard.type('Memnoter note clipboard'); await page.keyboard.press(`${nativeModifier}+a`); await page.keyboard.press(`${nativeModifier}+c`);
      await page.goto(`${origin}/files/word`); await toolbar.waitFor(); await start();
      assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+v`)), /Memnoter note clipboard/);
      await page.keyboard.press('Control+Home'); await page.keyboard.press('Control+Shift+End'); await page.keyboard.press(`${nativeModifier}+c`);
      await page.goto(`${origin}/module`); await note.waitFor(); await note.click(); await page.keyboard.press('Control+End'); await page.keyboard.press(`${nativeModifier}+v`);
      await page.waitForFunction(() => document.querySelector('.tiptap')?.textContent.includes('Original paragraph'));
    });
    if (process.env.WORD_HEADER_FIXTURE) scenario('imported different first page header', async () => {
      const base64 = (await readFile(process.env.WORD_HEADER_FIXTURE)).toString('base64');
      await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
      await page.reload(); await toolbar.waitFor();
      assert.match(await xml(), /<w:titlePg/);
      const before = await parts(); const normalHeader = await before.file('word/header1.xml').async('string');
      await menu('Insert', 'Header'); await page.waitForTimeout(600); await saved(() => page.keyboard.type('First page edit'));
      const after = await parts(); assert.equal(await after.file('word/header1.xml').async('string'), normalHeader);
      assert.match(await after.file('word/header3.xml').async('string'), /First page edit/);
      await page.keyboard.press('Escape'); await page.reload(); await toolbar.waitFor(); assert.match(await (await parts()).file('word/header3.xml').async('string'), /First page edit/);
    });
    scenario('header footer and page number', async () => {
      await menu('Insert', 'Header'); await page.waitForTimeout(600); await saved(() => page.keyboard.type('Header text')); await page.keyboard.press('Escape'); await page.waitForTimeout(600);
      await menu('Insert', 'Footer'); await page.waitForTimeout(600); await saved(() => page.keyboard.type('Footer text')); await saved(() => menu('Insert', 'Page number')); await page.keyboard.press('Escape'); await page.waitForTimeout(1200);
      const zip = await parts(); const values = await Promise.all(Object.keys(zip.files).filter(name => /word\/(header|footer).*xml$/.test(name)).map(name => zip.file(name).async('string')));
      assert.ok(values.some(part => part.includes('Header text')), JSON.stringify({names: Object.keys(zip.files), values, body: await xml()})); assert.ok(values.some(part => part.includes('Footer text') && part.includes('PAGE')), JSON.stringify({values, body: await xml()}));
      await start(); await saved(() => menu('Insert', 'Page break'));
      await page.locator('.layout-page').nth(1).waitFor();
      assert.match(await page.locator('.layout-page').first().innerText(), /Footer text1/);
      assert.match(await page.locator('.layout-page').nth(1).innerText(), /Footer text2/);
    });
    scenario('horizontal line is a paragraph bottom border', async () => {
      assert.match(await saved(() => menu('Insert', 'Horizontal line')), /<w:pBdr><w:bottom w:val="single"/);
      assert.doesNotMatch(await saved(() => tool('Undo')), /<w:pBdr>/);
    });
    for (const item of ['Page break', 'Section break (next page)', 'Section break (continuous)', 'Footnote', 'Endnote', 'Date']) scenario(item, async () => {
      const pattern = item === 'Page break' ? /w:type="page"/ : item.startsWith('Section') ? /<w:sectPr>/ : item === 'Date' ? /DATE/ : new RegExp('<w:' + item.toLowerCase() + 'Reference');
      assert.match(await saved(() => menu('Insert', item)), pattern); await saved(() => tool('Undo'));
    });
    scenario('layout whole document and caret section undo reopen', async () => {
      const zip = await parts();
      zip.file('word/document.xml', (await xml()).replace('</w:pPr>', '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:pPr>'));
      const base64 = await zip.generateAsync({ type: 'base64' });
      await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
      await page.reload(); await toolbar.waitFor(); await start();
      const whole = await saved(() => menu('Page', 'Landscape'));
      assert.equal((whole.match(/w:w="15840" w:h="12240"/g) ?? []).length, 2);
      await saved(() => tool('Undo'));
      for (const [item, pattern] of [['Narrow margins', /w:left="720"/g], ['2 columns', /<w:cols><w:col [^>]*\/><w:col [^>]*\/><\/w:cols>/g]]) {
        for (const [scope, count] of [['Whole document', 2], ['This section', 1]]) {
          await menu('Page', scope); const value = await saved(() => menu('Page', item)); assert.equal((value.match(pattern) ?? []).length, count, `${item} ${scope}: ${value}`); await saved(() => tool('Undo'));
        }
      }
      for (const [scope, count] of [['Whole document', 2], ['This section', 1]]) {
        await menu('Page', 'Page setup…'); await page.getByRole('dialog').getByRole('button', { name: 'Apply to', exact: true }).click(); await page.getByRole('menuitem', { name: scope, exact: true }).click();
        await page.getByRole('dialog').getByLabel(/Width \(/).fill('8');
        const value = await saved(() => page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click()); assert.equal((value.match(/w:w="11520"/g) ?? []).length, count); await saved(() => tool('Undo'));
      }
      await menu('Page', 'This section');
      const one = await saved(() => menu('Page', 'Landscape'));
      assert.equal((one.match(/w:w="15840" w:h="12240"/g) ?? []).length, 1);
      assert.equal((one.match(/w:w="12240" w:h="15840"/g) ?? []).length, 1);
      assert.match(one.slice(0, one.indexOf('</w:pPr>')), /w:w="15840" w:h="12240"/);
      await page.locator('.word-editor .layout-page').getByText('Separate words', { exact: true }).last().click();
      const second = await saved(() => menu('Page', 'Narrow margins'));
      const sections = second.match(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g);
      assert.equal(sections.length, 2); assert.doesNotMatch(sections[0], /w:left="720"/); assert.match(sections[1], /w:left="720"/);
      await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), second);
    });
    scenario('symbol returns focus and saves', async () => {
      await menu('Insert', 'Symbol'); await page.getByRole('dialog').getByRole('textbox').fill('copyright');
      await page.getByRole('dialog').getByRole('button', { name: '©', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Insert', exact: true }).click();
      await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
      assert.match(await saved(() => page.keyboard.type('after')), /©after/);
      await saved(() => tool('Undo'));
    });
    scenario('table of contents from real heading', async () => {
      await start(true); await menu('Paragraph style', 'Heading 2'); await page.keyboard.press('Control+End'); assert.match(await saved(() => menu('Insert', 'Table of contents')), /PAGEREF _Toc/);
      await page.locator('.layout-page a[href^="#_Toc"]').first().click();
      assert.match(await saved(() => page.keyboard.type('Jumped ')), /w:val="Heading2"[\s\S]*?Jumped Original paragraph/);
    });
    for (const representation of ['fields', 'block content control']) scenario('update table of contents ' + representation + ' current headings pages undo reopen', async () => {
      const fixture = await parts();
      fixture.file('word/document.xml', (await xml()).replace('w:val="Normal"', 'w:val="Heading2"').replace('<w:sectPr>', '<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:pageBreakBefore/></w:pPr><w:r><w:t>Later heading</w:t></w:r></w:p><w:p><w:r><w:t>Contents here</w:t></w:r></w:p><w:sectPr>'));
      const base64 = await fixture.generateAsync({ type: 'base64' });
      await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
      await page.reload(); await toolbar.waitFor();
      await page.locator('.word-editor .layout-page').getByText('Contents here', { exact: true }).last().click();
      await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await saved(() => page.keyboard.press('Backspace'));
      await saved(() => menu('Insert', 'Table of contents'));
      if (representation === 'block content control') {
        const zip = await parts(); const value = await xml();
        const tocParagraphs = (value.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) ?? []).filter(paragraph => /<w:t>Contents<\/w:t>|PAGEREF _Toc/.test(paragraph)).join('');
        zip.file('word/document.xml', value.replace(tocParagraphs, '<w:sdt><w:sdtPr><w:id w:val="99"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' + tocParagraphs + '</w:sdtContent></w:sdt>'));
        const base64 = await zip.generateAsync({ type: 'base64' });
        await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
        await page.reload(); await toolbar.waitFor();
      }
      await page.locator('.word-editor .layout-page').getByText('Separate words', { exact: true }).last().click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await saved(() => menu('Paragraph style', 'Heading 2'));
      await page.locator('.layout-page').getByText('Original paragraph', { exact: true }).first().click(); await page.keyboard.press('Home'); await saved(() => page.keyboard.type('Revised '));
      const before = await xml();
      const updated = await saved(() => menu('Insert', 'Update table of contents'));
      assert.equal((updated.match(/PAGEREF _Toc/g) ?? []).length, 3);
      assert.equal((updated.match(/<w:t>Contents<\/w:t>/g) ?? []).length, 1);
      assert.match(updated, /<w:t>Revised Original paragraph<\/w:t>/);
      assert.match(updated, /<w:t>Separate words<\/w:t>/);
      assert.match(updated, /<w:t>2<\/w:t>/);
      if (representation === 'block content control') assert.match(updated, /<w:docPartGallery w:val="Table of Contents"/);
      await page.locator('.layout-page').getByText('Contents', { exact: true }).last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(proof, 'updated-toc-' + representation.replaceAll(' ', '-') + '.png') });
      assert.equal(await saved(() => tool('Undo')), before);
      await saved(() => tool('Redo'));
      await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), updated);
      const entry = page.locator('.layout-page a[href^="#_Toc"]').first(); await entry.click({ button: 'right' });
      await page.getByRole('button', { name: 'Update table of contents', exact: true }).waitFor();
      await saved(() => page.getByRole('button', { name: 'Update table of contents', exact: true }).click());
      assert.equal(((await xml()).match(/<w:t>Contents<\/w:t>/g) ?? []).length, 1);
      await page.locator('.layout-page').getByText('Revised Original paragraph', { exact: true }).first().click();
      await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await saved(() => menu('Paragraph style', 'Normal text'));
      const beforeRemoval = await xml();
      const removed = await saved(() => menu('Insert', 'Update table of contents'));
      assert.equal((removed.match(/PAGEREF _Toc/g) ?? []).length, 2);
      assert.equal(await saved(() => tool('Undo')), beforeRemoval);
    });
    scenario('suggesting text and formatting', async () => {
      await page.getByRole('button', { name: 'Editing', exact: true }).click(); await page.getByRole('menuitem', { name: 'Suggesting', exact: true }).click(); await page.waitForTimeout(300);
      assert.match(await saved(() => page.keyboard.type('Suggested')), /<w:ins[ >]/); await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End'); assert.match(await saved(() => tool('Bold')), /w:rPrChange/);
    });
    scenario('find replace colours zoom ruler viewing', async () => {
      await page.keyboard.press(`${nativeModifier}+Alt+f`);
      await page.getByRole('textbox', { name: 'Find', exact: true }).fill('Original');
      await page.getByRole('textbox', { name: 'Replace with', exact: true }).fill('Changed');
      assert.match(await saved(() => page.getByRole('button', { name: 'Replace', exact: true }).click()), /Changed paragraph/);
      await page.getByRole('textbox', { name: 'Find', exact: true }).fill('paragraph'); await page.getByRole('textbox', { name: 'Replace with', exact: true }).fill('section');
      assert.match(await saved(() => page.getByRole('button', { name: 'Replace all', exact: true }).click()), /Changed section/);
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: /^Actual size/ }).click();
      for (let step = 0; step < 5; step++) await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
      assert.equal(await page.getByLabel('Zoom level', { exact: true }).innerText(), '150%');
      await page.getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('menuitem', { name: 'Ruler', exact: true }).click();
      await page.locator('.docx-horizontal-ruler').waitFor();
      await page.getByRole('button', { name: 'Editing', exact: true }).click(); await page.getByRole('menuitem', { name: 'Viewing', exact: true }).click();
      assert.equal(await toolbar.getByRole('button', { name: 'Bold', exact: true }).isDisabled(), true);
      const before = await xml(); await page.locator('.word-editor .layout-page').getByText('Changed section', { exact: true }).last().click(); await page.keyboard.type('Blocked'); await page.waitForTimeout(800); assert.equal(await xml(), before);
    });
    scenario('colour none and shortcut controls', async () => {
      await start(true);
      for (const [shortcut, pattern] of [['b', /<w:b[ />]/], ['i', /<w:i[ />]/], ['u', /<w:u /], ['Shift+8', /<w:numPr>/], ['Shift+7', /<w:numPr>/], ['Shift+]', /w:left="720"/]]) {
        assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+${shortcut}`)), pattern, shortcut); await saved(() => tool('Undo'));
      }
      await saved(() => page.keyboard.press(`${nativeModifier}+Shift+]`)); assert.doesNotMatch(await saved(() => page.keyboard.press(`${nativeModifier}+Shift+[`)), /w:left="720"/);
      await saved(() => page.keyboard.press(`${nativeModifier}+b`)); assert.doesNotMatch(await saved(() => page.keyboard.press(`${nativeModifier}+Backslash`)), /<w:b[ />]/);
      await page.keyboard.press(`${nativeModifier}+l`); await page.getByRole('textbox', { name: 'Link URL', exact: true }).waitFor(); await page.keyboard.press('Escape');
      await start(true); await tool('Text colour'); await saved(() => page.getByRole('button', { name: '#CC0000', exact: true }).click()); await tool('Text colour'); assert.doesNotMatch(await saved(() => page.getByRole('button', { name: 'Automatic', exact: true }).click()), /CC0000/);
      await tool('Highlight'); await saved(() => page.getByRole('button', { name: '#FFFF00', exact: true }).click()); await tool('Highlight'); assert.doesNotMatch(await saved(() => page.getByRole('button', { name: 'None', exact: true }).click()), /w:highlight/);
    });
    scenario('thirty fast undo redo and reopen', async () => {
      await start(true); for (let i = 0; i < 30; i++) await tool(i % 2 ? 'Italic' : 'Bold');
      const before = await saved(() => tool('Underline'));
      const savesBeforeUndo = await page.evaluate(() => window.wordFixture.saves);
      for (let i = 0; i < 30; i++) await page.keyboard.press(`${nativeModifier}+z`);
      for (let i = 0; i < 30; i++) await page.keyboard.press(`${nativeModifier}+Shift+z`);
      await page.getByRole('button', { name: 'Files', exact: true }).first().click();
      await page.waitForURL(url => url.pathname !== '/files/word');
      await page.waitForFunction(count => window.wordFixture.saves > count, savesBeforeUndo);
      assert.equal(await xml(), before);
      await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
      await toolbar.waitFor();
      await page.locator('.layout-page').getByText('Original paragraph', { exact: true }).waitFor();
      assert.equal(await xml(), before);
    });
});


test('Word native input preserves whole-document clipboard, Unicode input and undo', { timeout: 120000 }, async () => {
  const zip = await JSZip.loadAsync(await docx(), { base64: true });
  const texts = Array.from({ length: 40 }, (_, page) => Array.from({ length: 4 }, (_, paragraph) => `Page ${page + 1} original paragraph ${paragraph + 1}.`)).flat();
  const body = texts.map((text, index) => `<w:p><w:pPr>${index && index % 4 === 0 ? '<w:pageBreakBefore/>' : ''}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join('');
  zip.file('word/document.xml', (await zip.file('word/document.xml').async('string')).replace(/<w:body>.*?<w:sectPr>/s, `<w:body>${body}<w:sectPr>`));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  const requested = process.env.BROWSER; const useWebKit = requested === 'webkit'; if (!useWebKit) process.env.BROWSER = 'chromium';
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, ...(useWebKit ? {} : { permissions: ['clipboard-read', 'clipboard-write'] }) });
    await page.addInitScript(({ base64 }) => {
      const record = { id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Native input.docx', kind: 'docx', size: 100, available: true, createdAt: 0, contentId: 'v1' };
      window.nativeSaved = base64;
      const callbacks = new Map();
      window.installTestBridge({ tauri: {
        transformCallback(callback) { const id = callbacks.size + 1; callbacks.set(id, callback); return id; },
        invoke: async (command, args) => {
          if (command === 'plugin:event|listen' && args.event === 'menu') {
            window.wordMenu = payload => callbacks.get(args.handler)({ event: 'menu', id: 1, payload });
          }
          if (command.startsWith('plugin:')) return 1;
          if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
          if (command === 'list_documents') return [record];
          if (command === 'read_document_content') return { contentId: record.contentId, base64: window.nativeSaved };
          if (command === 'save_document_content') { window.nativeSaved = args.bytesBase64; record.contentId += 'x'; return { ...record }; }
          return [];
        },
      } });
    }, { base64: await zip.generateAsync({ type: 'base64' }) });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    await page.locator('.word-engine:not([inert])').waitFor();
    const middle = page.locator('.layout-page').nth(20);
    await middle.scrollIntoViewIfNeeded();
    await middle.getByText(texts[80], { exact: true }).click();
    await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes('Page 21'));
    assert.ok((await page.getByRole('textbox', { name: 'Document content', exact: true }).first().ariaSnapshot()).includes(texts[80]), 'the active visible text remains readable through the native input accessibility tree');
    const visibleText = await page.locator('.word-editor').ariaSnapshot();
    for (const text of texts.slice(80, 84)) assert.ok(visibleText.includes(text), 'every visible paragraph remains readable outside the native input window');
    await page.locator('.layout-page').first().scrollIntoViewIfNeeded();
    await page.locator('.layout-page').first().getByText(texts[0], { exact: true }).waitFor({ state: 'visible' });
    const scrolledText = await page.locator('.word-editor').ariaSnapshot();
    for (const text of texts.slice(0, 4)) assert.ok(scrolledText.includes(text), 'scrolling away from the caret keeps the visible page readable');
    // AppKit consumes Cmd+F and sends the focused Tauri window a menu event.
    // Exercise the registered bridge handler on Mac and the JS binding elsewhere.
    if (process.platform === 'darwin') await page.evaluate(() => window.wordMenu('find'));
    else await page.keyboard.press(`${nativeModifier}+f`);
    await page.getByRole('textbox', { name: 'Find', exact: true }).fill(texts[80]);
    await middle.scrollIntoViewIfNeeded();
    await middle.getByText(texts[80], { exact: true }).click();
    await page.locator('.word-editor').getByRole('button', { name: 'Close', exact: true }).click();
    if (useWebKit) assert.ok((await page.locator('.ProseMirror').first().textContent()).length < texts.join('').length / 4, 'WebKit bounds native text DOM while retaining the whole document');
    const copyAll = async () => {
      await page.keyboard.press(`${nativeModifier}+a`);
      if (useWebKit) return page.evaluate(() => {
        const clipboardData = new DataTransfer();
        document.activeElement.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }));
        return clipboardData.getData('text/plain');
      });
      await page.keyboard.press(`${nativeModifier}+c`);
      return page.evaluate(() => navigator.clipboard.readText());
    };
    const copied = await copyAll();
    assert.deepEqual(copied.trim().split(/\n+/), texts, 'select-all and native copy retain every model paragraph, including unmounted ones');
    await middle.getByText(texts[80], { exact: true }).click();
    await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes('Page 21'));
    await page.keyboard.insertText('café naïve ');
    // Move away from the accent insertion so composition has its own undo group.
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const selection = getSelection(), paragraph = selection?.focusNode?.parentElement?.closest('p');
      if (!paragraph || !selection.focusNode) return false;
      const range = document.createRange(); range.selectNodeContents(paragraph); range.setStart(selection.focusNode, selection.focusOffset);
      return range.toString() === '';
    });
    const beforeComposition = await page.evaluate(() => window.nativeSaved);
    if (useWebKit) await page.keyboard.insertText('日本');
    else {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
      await cdp.send('Input.insertText', { text: '日本' });
    }
    await page.waitForFunction(() => [...document.querySelectorAll('.layout-line')].some(line => line.textContent.includes('日本')));
    await page.waitForFunction(before => window.nativeSaved !== before, beforeComposition);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.layout-line')].some(line => line.textContent.includes('café naïve ')) && ![...document.querySelectorAll('.layout-line')].some(line => line.textContent.includes('日本')));
    const after = await copyAll();
    assert.ok(after.includes(texts[0]) && after.includes(texts.at(-1)), 'undo preserves the unmounted ends of the document');
    assert.ok(after.includes('café naïve ') && !after.includes('日本'), 'undo removes only the committed composition');
    // The browser's spelling/autocorrect replacement carries a DOM target
    // range. It must still address the correct model text in a native window.
    await middle.locator('.layout-line').filter({ hasText: 'café naïve ' }).first().click();
    await page.evaluate(() => {
      const root = document.querySelector('.ProseMirror');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const offset = node.textContent.indexOf('café');
        if (offset < 0) continue;
        const event = new InputEvent('beforeinput', { inputType: 'insertReplacementText', data: 'cafe', bubbles: true, cancelable: true });
        Object.defineProperty(event, 'getTargetRanges', { value: () => [new StaticRange({ startContainer: node, startOffset: offset, endContainer: node, endOffset: offset + 4 })] });
        root.dispatchEvent(event);
        return;
      }
      throw new Error('Accented text was not present in the native input window');
    });
    await page.waitForFunction(() => [...document.querySelectorAll('.layout-line')].some(line => line.textContent.includes('cafe naïve ')));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.layout-line')].some(line => line.textContent.includes('café naïve ')));
  } finally { process.env.BROWSER = requested ?? ''; await browser?.close(); await server.close(); }
});
