import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { docx, nativeModifier, wordTextTest } from './support/word-text.mjs';

wordTextTest('Word input and clipboard save OOXML', import.meta.url, scenario => {
  scenario('native composition after typing across formatting runs', async ({ page, toolbar, saved }) => {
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
  scenario('native composition in empty paragraphs after Enter and Backspace', async ({ page, toolbar, saved }) => {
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
    // The toolbar mounts before the reloaded document has painted its text.
    await page.locator('.layout-page').getByText('語', { exact: true }).waitFor();
    assert.equal(await page.locator('.layout-page').getByText('日本', { exact: true }).count(), 1);
    assert.equal(await page.locator('.layout-page').getByText('語', { exact: true }).count(), 1);
  });
  scenario('clipboard plain rich and unformatted', async ({ page, saved }) => {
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
  ]) scenario('paste first block ' + name, async ({ page, toolbar, tool, xml, saved, start }) => {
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
  scenario('paste heading merges into nonempty paragraph', async ({ page, saved, start }) => {
    await start();
    await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<h2>First heading</h2><p>Following body</p>'], { type: 'text/html' }), 'text/plain': new Blob(['Fallback'], { type: 'text/plain' }) })]));
    const pasted = await saved(() => page.keyboard.press(`${nativeModifier}+v`));
    assert.doesNotMatch(pasted.slice(0, pasted.indexOf('</w:p>')), /<w:outlineLvl|w:val="Heading2"/);
    assert.match(pasted, /First heading/); assert.match(pasted, /Original paragraph/);
  });
  scenario('clipboard between Memnoter note and Word', async ({ page, toolbar, saved, start, origin }) => {
    await page.goto(`${origin}/module`);
    const note = page.locator('.tiptap[contenteditable="true"]'); await note.waitFor(); await note.click(); await page.keyboard.type('Memnoter note clipboard'); await page.keyboard.press(`${nativeModifier}+a`); await page.keyboard.press(`${nativeModifier}+c`);
    await page.goto(`${origin}/files/word`); await toolbar.waitFor(); await start();
    assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+v`)), /Memnoter note clipboard/);
    await page.keyboard.press('Control+Home'); await page.keyboard.press('Control+Shift+End'); await page.keyboard.press(`${nativeModifier}+c`);
    await page.goto(`${origin}/module`); await note.waitFor(); await note.click(); await page.keyboard.press('Control+End'); await page.keyboard.press(`${nativeModifier}+v`);
    await page.waitForFunction(() => document.querySelector('.tiptap')?.textContent.includes('Original paragraph'));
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
