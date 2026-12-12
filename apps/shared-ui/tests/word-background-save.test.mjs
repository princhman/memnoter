import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { chromium, webkit } from 'playwright';
import JSZip from 'jszip';
import { installTestBridge } from './support/browser.mjs';

// The parser's lazy chunk graph differs from Vite development mode. Exercise
// the shipped worker bundle, including the parse after its first selective save.
test('production Word ownership and background saves', { timeout: 180_000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'word-save-production-'));
  const root = new URL('..', import.meta.url).pathname;
  const outDir = process.env.WORD_SAVE_DIST ?? join(temporary, 'dist');
  let server, browser;
  try {
    if (!process.env.WORD_SAVE_DIST) await build({ root, logLevel: 'silent', build: { outDir, emptyOutDir: true } });
    server = await preview({ root, logLevel: 'error', build: { outDir }, preview: { port: 0, strictPort: false } });
    browser = await (process.env.BROWSER === 'chromium' ? chromium : webkit).launch();
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p>${Array.from({ length: 10 }, (_, index) => `<w:p><w:r><w:t>Filler paragraph ${index + 1}</w:t></w:r></w:p>`).join('')}<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Middle paragraph</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`);
    const base64 = await zip.generateAsync({ type: 'base64' });
    const field = '<w:fldSimple w:instr="NUMPAGES"><w:r><w:t>1</w:t></w:r></w:fldSimple>';
    let countedXml = await zip.file('word/document.xml').async('string');
    countedXml = countedXml.replace('First paragraph</w:t></w:r>', `First paragraph Total pages </w:t></w:r>${field}`)
      .replaceAll('<w:p><w:r><w:t>Filler', '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Filler')
      .replace('<w:sectPr>', `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Table total pages </w:t></w:r>${field}</w:p></w:tc></w:tr></w:tbl><w:sectPr>`);
    zip.file('word/document.xml', countedXml);
    const countedBase64 = await zip.generateAsync({ type: 'base64' });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(15_000);
    // Resolve the relative production entry at one canonical URL. Rewriting asset
    // requests instead can evaluate the shared entry twice in WebKit.
    await page.route(/\/files\/word(?:\?.*)?$/, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replaceAll('"./assets/', '"/assets/') });
    });
    const initialize = ({ base64, countedBase64 }) => {
      if (location.search.includes("page-count")) base64 = countedBase64;
      const record = { id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Worker.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: 'base' };
      window.wordSave = { base64, saves: 0, workerSaves: 0, failures: [] };
      const NativeWorker = Worker;
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args);
          if (String(args[0]).includes('word-save')) {
            this.addEventListener('message', ({ data }) => {
              if (data.type === 'saved') wordSave.workerSaves++;
              if (data.type === 'failed') wordSave.failures.push(data.message);
            });
            this.addEventListener('error', event => wordSave.failures.push(event.message));
          }
        }
      };
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: wordSave.base64 };
        if (command === 'save_document_content') { wordSave.base64 = args.bytesBase64; record.contentId = 'save-' + ++wordSave.saves; return { ...record }; }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    };
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};(${initialize.toString()})(${JSON.stringify({ base64, countedBase64 })});`);
    const url = `http://localhost:${server.httpServer.address().port}/files/word`;
    await t.test('a fresh sole pane stays editable', async () => {
      for (let opening = 0; opening < 4; opening++) {
        await page.goto(url);
        await page.locator('.word-engine:visible .layout-page').first().waitFor();
        await page.waitForFunction(() => !document.querySelector('.word-loading'));
        assert.equal(await page.getByText('Open for editing in another pane', { exact: true }).count(), 0, 'a fresh sole pane owns its editor');
        assert.equal(await page.locator('.word-editor .ProseMirror[contenteditable=true]').count(), 1);
      }
    });
    await t.test('the worker keeps saving after an autosave and a paragraph click', async () => {
      // Keep the worker's transport regression independent of the ownership case.
      for (let attempt = 0; !await page.locator('.word-editor .ProseMirror[contenteditable=true]').count() && attempt < 20; attempt++) {
        await page.goto(url);
        await page.locator('.word-engine:visible .layout-page').first().waitFor();
        await page.waitForFunction(() => !document.querySelector('.word-loading'));
      }
      const clickParagraph = async text => {
        await page.locator('.layout-page').getByText(text, { exact: true }).last().click();
        await page.waitForFunction(text => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes(text), text);
      };
      await clickParagraph('First paragraph');
      await page.keyboard.type('x'.repeat(25), { delay: 10 });
      await page.waitForFunction(() => wordSave.saves >= 1 || wordSave.failures.length);
      assert.deepEqual(await page.evaluate(() => wordSave.failures), []);
      assert.equal(await page.evaluate(() => wordSave.workerSaves), 1);
      await clickParagraph('Middle paragraph');
      await page.keyboard.type('SECOND-SAVE', { delay: 10 });
      await page.waitForFunction(() => wordSave.saves >= 2 || wordSave.failures.length);
      assert.deepEqual(await page.evaluate(() => wordSave.failures), [], 'the lazy post-save parser does not replace the worker receiver');
      assert.equal(await page.evaluate(() => wordSave.workerSaves), 2, 'later autosaves still run in the worker');
      const saved = await JSZip.loadAsync(await page.evaluate(() => wordSave.base64), { base64: true });
      const xml = await saved.file('word/document.xml').async('string');
      assert.match(xml, /xxxxxxxxxxxxxxxxxxxxxxxxx/);
      assert.match(xml, /SECOND-SAVE/);
      const withoutEdits = xml.replace(/x{25}|SECOND-SAVE/g, "");
      assert.match(withoutEdits, /First paragraph/);
      assert.match(withoutEdits, /Middle paragraph/);
      assert.match(xml, /w:pageBreakBefore/);
    });
    await t.test('windowed input preserves document navigation, selection, copy, find and accents', async () => {
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      const start = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
      const end = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
      await page.keyboard.press(end);
      await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes('SECOND-SAVE'));
      await page.keyboard.press(start);
      await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes('x'.repeat(25)));
      await page.keyboard.press('End');
      await page.waitForFunction(() => getSelection()?.focusNode?.nodeType === Node.TEXT_NODE && getSelection().focusOffset === getSelection().focusNode.textContent.length);
      for (let key = 0; key < 22; key++) {
        const length = await page.evaluate(() => getSelection().toString().length);
        await page.keyboard.press('Shift+ArrowRight');
        await page.waitForFunction(length => getSelection().toString().length > length, length);
      }
      assert.match(await page.evaluate(() => getSelection().toString()), /Filler paragraph 1/);
      await page.keyboard.press(`${mod}+a`);
      const copied = await page.evaluate(() => {
        const clipboardData = new DataTransfer();
        document.activeElement.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }));
        return { plain: clipboardData.getData('text/plain'), html: clipboardData.getData('text/html') };
      });
      for (const content of [copied.plain, copied.html]) {
        assert.match(content, /Filler paragraph 10/);
        assert.match(content, /xxxxxxxxxxxxxxxxxxxxxxxxx/);
        assert.match(content, /SECOND-SAVE/);
      }
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press(end);
      const beforeAccent = await page.evaluate(() => getSelection().anchorNode.parentElement.closest('p').textContent);
      await page.keyboard.insertText('é');
      await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes('é'));
      await page.keyboard.press(`${mod}+z`);
      await page.waitForFunction(text => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent === text, beforeAccent);
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: /^Find(?: (?:Ctrl|⌘).*)?$/ }).click();
      const find = page.getByRole('textbox', { name: 'Find', exact: true });
      await find.fill('Filler paragraph 9');
      const bar = find.locator('..');
      await bar.getByText('1/1', { exact: true }).waitFor();
      await bar.getByRole('button', { name: 'Close', exact: true }).click();
    });
    await t.test('page-count fields in paragraphs and tables refresh across page changes', async () => {
      await page.goto(url + '?page-count');
      await page.locator('.word-engine:visible .layout-page').first().waitFor();
      await page.waitForFunction(() => !document.querySelector('.word-loading'));
      const initialPages = await page.locator('.layout-page').count();
      assert.ok(initialPages >= 10, 'the fixture uses the virtual page renderer');
      const checkCount = async total => {
        for (const [index, label] of [[0, 'Total pages '], [initialPages - 1, 'Table total pages ']]) {
          await page.locator('.layout-page').nth(index).scrollIntoViewIfNeeded();
          await page.waitForFunction(({ index, text }) => document.querySelectorAll('.layout-page')[index]?.textContent.includes(text), { index, text: label + total });
        }
      };
      await checkCount(initialPages);
      await page.locator('.layout-page').getByText('Middle paragraph', { exact: true }).last().click();
      await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes('Middle paragraph'));
      const end = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
      await page.keyboard.press(end);
      for (let key = 0; key < 96; key++) await page.keyboard.press('Enter');
      await page.waitForFunction(count => document.querySelectorAll('.layout-page').length > count, initialPages);
      // Textless native paragraphs must still accept real input and selections.
      // Their WebKit word-boundary widgets must never become document text.
      await page.evaluate(() => {
        const node = getSelection().anchorNode;
        wordSave.blankParagraph = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement).closest('p');
      });
      assert.equal(await page.evaluate(() => !!wordSave.blankParagraph), true);
      await page.keyboard.press('Shift+ArrowLeft');
      await page.waitForFunction(() => {
        const selection = getSelection();
        const node = selection.focusNode;
        const paragraph = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('p');
        return !selection.isCollapsed && paragraph !== wordSave.blankParagraph;
      });
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(() => {
        const selection = getSelection(), node = selection.focusNode;
        return selection.isCollapsed && (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('p') === wordSave.blankParagraph;
      });
      await page.keyboard.insertText('é');
      await page.keyboard.press('Shift+ArrowLeft');
      assert.equal(await page.evaluate(() => getSelection().toString()), 'é');
      await page.keyboard.press('Backspace');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await checkCount(await page.locator('.layout-page').count());
      await page.keyboard.press(end);
      const saves = await page.evaluate(() => wordSave.saves);
      for (let key = 0; key < 96; key++) await page.keyboard.press('Backspace');
      await page.waitForFunction(count => document.querySelectorAll('.layout-page').length === count, initialPages);
      await checkCount(initialPages);
      await page.waitForFunction(n => wordSave.saves > n, saves);
      const saved = await JSZip.loadAsync(await page.evaluate(() => wordSave.base64), { base64: true });
      assert.doesNotMatch(await saved.file('word/document.xml').async('string'), /\u200b/);
      assert.deepEqual(await page.evaluate(() => wordSave.failures), []);
    });
  } finally { await browser?.close(); await server?.close(); await rm(temporary, { recursive: true, force: true }); }
});
