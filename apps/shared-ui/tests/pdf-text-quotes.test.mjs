import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { browserHarness, installTestBridge } from './support/browser.mjs';

for (const engine of [chromium, webkit]) test(`text quotes insert atomically through the normal note owner and survive HTML and Yjs (${engine.name()})`, async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await engine.launch({ headless: true });
    const page = await browser.newPage();
    if (process.env.PDF_CPU_LOAD && engine === chromium) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 6 });
    page.on('pageerror', console.error);
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};
      window.receipts = []; window.uploads = 0;
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') { window.receipts.push(args); return { id: window.receipts.length, bytes: args.bytes }; }
        if (command === 'save_file') { window.uploads++; throw new Error('Text must never upload'); }
        throw new Error('Unexpected command: ' + command);
      } } });`);
    // Reader controls can subscribe after a quick focus/caret/blur cycle as
    // the native workspace opens. The editor still owns a valid selection.
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-quotes.html?late-reader`);
    await page.waitForFunction(() => window.textQuoteTest);
    await page.evaluate(() => {
      const { editor } = window.textQuoteTest;
      editor.commands.setContent('<p>Before after</p>');
      editor.commands.focus(8);
    });
    await page.getByRole('button', { name: 'Open reader', exact: true }).click();
    await page.evaluate(() => window.textQuoteTest.pendingPdfQuote.setState(() => ({
      id: 'late-reader', moduleId: 'quote-module', kind: 'text', status: 'draft',
      parts: [{ text: 'Late reader quote', source: { documentId: 'pdf-one', page: 1, name: 'Lecture.pdf', region: { x: .1, y: .2, width: .5, height: .4 } } }],
    })));
    await page.getByRole('button', { name: 'Insert at cursor', exact: true }).click();
    const lateText = await page.locator('.tiptap').textContent();
    assert.ok(lateText.indexOf('Before') < lateText.indexOf('Late reader quote') && lateText.indexOf('Late reader quote') < lateText.lastIndexOf('after'), lateText);
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-quotes.html`);
    await page.waitForFunction(() => window.textQuoteTest);
    const parts = [1, 2].map(page => ({ text: page === 1 ? '<script>unsafe & editable</script>\nSecond line' : 'Next page x2 12', ...page === 2 && { content: [['Next page ', { tex: 'x^2', display: false }], [{ tex: '\\frac{1}{2}', display: true }]] }, source: { documentId: 'pdf-one', page, name: 'Lecture.pdf', region: { x: .1, y: .2, width: .5, height: .4 } } }));
    await page.evaluate(() => { const { editor } = window.textQuoteTest; editor.commands.setContent('<p>before after</p>'); editor.commands.setTextSelection({ from: 8, to: 13 }); });
    const inserted = await page.evaluate(parts => {
      const { editor, owner } = window.textQuoteTest;
      let transactions = 0;
      const count = ({ transaction }) => { if (transaction.docChanged) transactions++; };
      editor.on('transaction', count); owner.insertTextQuote(editor, parts, { position: editor.state.selection.from }); editor.off('transaction', count);
      const json = editor.getJSON(); const html = editor.getHTML();
      editor.commands.undo(); const undone = editor.getText(); editor.commands.redo();
      return { json, html, undone, transactions };
    }, parts);
    assert.equal(inserted.transactions, 1); assert.equal(inserted.undone, 'before after');
    const quotes = inserted.json.content.filter(node => node.type === 'pdfTextQuote');
    assert.equal(quotes.length, 2);
    assert.deepEqual(quotes.map(node => node.attrs.pdfSource), parts.map(part => part.source));
    assert.ok(quotes.every(node => /^[0-9a-f-]{36}$/.test(node.attrs.quoteId) && !('imageId' in node.attrs)));
    assert.notEqual(quotes[0].attrs.quoteId, quotes[1].attrs.quoteId);
    assert.equal(inserted.json.content[0].content[0].text, 'before '); assert.equal(inserted.json.content.at(-1).content[0].text, 'after');
    assert.deepEqual(quotes[1].content.map(({ type, content }) => ({ type, content: content.map(({ attrs, ...node }) => node) })), [
      { type: 'paragraph', content: [{ type: 'text', text: 'Next page ' }, { type: 'inlineMath', content: [{ type: 'text', text: 'x^2' }] }] },
      { type: 'paragraph', content: [{ type: 'inlineMath', content: [{ type: 'text', text: '\\displaystyle \\frac{1}{2}' }] }] },
    ]);
    assert.ok(inserted.html.includes('&lt;script&gt;'));
    const persisted = await page.evaluate(async html => {
      const { editor, Y, Editor, noteExtensions, flushAll } = window.textQuoteTest;
      await flushAll({ timeoutMs: 5000 });
      const restored = new Y.Doc(); for (const receipt of window.receipts) Y.applyUpdate(restored, new Uint8Array(receipt.bytes));
      const clone = new Editor({ extensions: noteExtensions({ document: restored }) });
      await new Promise(resolve => setTimeout(resolve, 50));
      const rehydrated = clone.getJSON(); clone.destroy();
      const clipboard = new Editor({ extensions: noteExtensions({ document: new Y.Doc() }) });
      clipboard.commands.setContent(html + '<blockquote><p>Ordinary quote</p></blockquote>');
      const roundtrip = clipboard.getJSON(); clipboard.destroy();
      const id = editor.getJSON().content.find(node => node.type === 'pdfTextQuote').attrs.quoteId;
      let position; editor.state.doc.descendants((node, pos) => { if (node.attrs.quoteId === id) position = pos + 2; });
      editor.commands.insertContentAt(position, 'Edited ');
      return { rehydrated, roundtrip, edited: editor.getJSON().content.find(node => node.attrs?.quoteId === id), uploads: window.uploads, modules: window.receipts.map(r => r.moduleId) };
    }, inserted.html);
    assert.deepEqual(persisted.rehydrated.content.filter(n => n.type === 'pdfTextQuote'), quotes);
    const pastedQuotes = persisted.roundtrip.content.filter(n => n.type === 'pdfTextQuote');
    assert.deepEqual(pastedQuotes.map(n => n.attrs), quotes.map(n => n.attrs));
    assert.deepEqual(pastedQuotes.map(n => n.content.map(p => p.content)), quotes.map(n => n.content.map(p => p.content)));
    assert.equal(persisted.roundtrip.content.filter(n => n.type === 'blockquote').length, 1);
    assert.deepEqual(persisted.edited.attrs, quotes[0].attrs);
    assert.ok(persisted.edited.content[0].content[0].text.startsWith('Edited '));
    assert.equal(persisted.uploads, 0); assert.ok(persisted.modules.length && persisted.modules.every(id => id === 'quote-module'));
    const copied = await page.evaluate(() => {
      const { editor } = window.textQuoteTest;
      const before = editor.getJSON().content.filter(node => node.type === 'pdfTextQuote').map(node => node.attrs.quoteId);
      editor.commands.setTextSelection(1);
      editor.view.pasteHTML(editor.getHTML());
      const after = editor.getJSON().content.filter(node => node.type === 'pdfTextQuote').map(node => node.attrs.quoteId);
      return { before, after };
    });
    assert.equal(copied.after.length, copied.before.length * 2);
    assert.equal(new Set(copied.after).size, copied.after.length, 'pasted quotes need their own source-navigation identities');
    assert.ok(copied.before.every(id => copied.after.includes(id)), 'original quote identities stay stable');
    const denied = await page.evaluate(parts => {
      const { editor, owner, Editor, Y, noteExtensions } = window.textQuoteTest;
      const before = JSON.stringify(editor.getJSON());
      const attempt = (target = { position: 1 }, value = parts) => { try { owner.insertTextQuote(editor, value, target); return false; } catch { return true; } };
      editor.setEditable(false); const readOnly = attempt(); editor.setEditable(true);
      owner.editorRef.current = null; const wrongEditor = attempt(); owner.editorRef.current = editor;
      const other = new Editor({ extensions: noteExtensions({ document: new Y.Doc() }) });
      owner.editorRef.current = other;
      let wrongDocument = false;
      try { owner.insertTextQuote(other, parts, { position: 1 }); } catch { wrongDocument = true; }
      owner.editorRef.current = editor; other.destroy();
      const invalidPosition = attempt({ position: -1 }); const missingSection = attempt({ headingId: 'missing' });
      const invalidParts = attempt({ position: 1 }, [...parts, { ...parts[0], text: '' }]);
      return { readOnly, wrongEditor, wrongDocument, invalidPosition, missingSection, invalidParts, unchanged: before === JSON.stringify(editor.getJSON()), uploads: window.uploads };
    }, parts);
    assert.deepEqual(denied, { readOnly: true, wrongEditor: true, wrongDocument: true, invalidPosition: true, missingSection: true, invalidParts: true, unchanged: true, uploads: 0 });
    await page.evaluate(parts => window.textQuoteTest.pendingPdfQuote.setState(() => ({ id: crypto.randomUUID(), moduleId: 'quote-module', kind: 'text', parts: [{ ...parts[0], text: '' }], status: 'draft' })), parts);
    await page.getByRole('button', { name: 'Insert at cursor', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'invalid' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Retry images', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.textQuoteTest.pendingPdfQuote.state.status), 'draft');
    await page.evaluate(parts => window.textQuoteTest.pendingPdfQuote.setState(current => ({ ...current, parts })), parts);
    await page.keyboard.press('Control+Enter'); await page.waitForFunction(() => window.textQuoteTest.pendingPdfQuote.state === null);
    assert.equal(await page.evaluate(() => window.uploads), 0);
    const sections = await page.evaluate(parts => {
      const { editor, owner } = window.textQuoteTest;
      editor.commands.setContent({ type: 'doc', content: [
        { type: 'heading', attrs: { level: 1, 'data-toc-id': 'section-one' }, content: [{ type: 'text', text: 'First' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'First body' }] },
        { type: 'heading', attrs: { level: 1, 'data-toc-id': 'section-two' }, content: [{ type: 'text', text: 'Second' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Second body' }] },
      ] });
      owner.insertTextQuote(editor, [parts[0]], { headingId: 'section-one' });
      owner.insertTextQuote(editor, [parts[1]], { headingId: null });
      return editor.getJSON().content.map(node => node.type === 'pdfTextQuote' ? `quote ${node.attrs.pdfSource.page}` : node.content?.map(n => n.text).join(''));
    }, parts);
    assert.deepEqual(sections.filter(Boolean), ['First', 'First body', 'quote 1', 'Second', 'Second body', 'quote 2']);
  } finally { await browser?.close(); await server.close(); }
});

for (const engine of [chromium, webkit]) test(`End of note reveals a text quote from section focus and keeps a rejected draft (${engine.name()})`, async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch();
    const page = await browser.newPage();
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        throw new Error('Unexpected command: ' + command);
      } } });`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-quotes.html`);
    await page.waitForFunction(() => window.textQuoteTest);
    await page.evaluate(() => {
      const { editor, pendingPdfQuote } = window.textQuoteTest;
      editor.commands.setContent('<h1>First</h1><p>First body</p><h1>Last</h1><p>Last body</p>');
      editor.commands.showSection(0);
      pendingPdfQuote.setState(() => ({
        id: 'end-of-note', moduleId: 'quote-module', kind: 'text', status: 'draft',
        parts: [{ text: 'Quote for the end', source: { documentId: 'pdf-one', page: 1, name: 'Lecture.pdf', region: { x: .1, y: .2, width: .5, height: .4 } } }],
      }));
      const Plugin = editor.state.plugins[0].constructor;
      window.rejectEdits = new Plugin({ filterTransaction: tr => !tr.docChanged });
      editor.registerPlugin(window.rejectEdits);
    });
    const insertAtEnd = async () => {
      await page.getByRole('button', { name: 'Choose section' }).click();
      await page.getByRole('button', { name: 'End of note', exact: true }).click();
    };
    const lastHeading = page.locator('.tiptap > h1').filter({ hasText: 'Last' });
    await lastHeading.waitFor({ state: 'hidden' });
    await insertAtEnd();
    await page.getByRole('alert').filter({ hasText: 'Could not insert the quote' }).waitFor();
    assert.equal(await page.evaluate(() => window.textQuoteTest.pendingPdfQuote.state.status), 'draft');

    await page.evaluate(() => {
      const { editor } = window.textQuoteTest;
      editor.view.updateState(editor.state.reconfigure({ plugins: editor.state.plugins.filter(plugin => plugin !== window.rejectEdits) }));
    });
    await insertAtEnd();
    await page.locator('.tiptap').getByText('Quote for the end', { exact: true }).waitFor();
    await page.getByRole('group', { name: 'Text quote actions' }).waitFor({ state: 'detached' });
    await lastHeading.waitFor();
    const tail = await page.locator('.tiptap').evaluate(({ editor }) =>
      editor.getJSON().content.slice(2).filter(node => node.content?.length).map(node => node.type));
    assert.deepEqual(tail, ['heading', 'paragraph', 'pdfTextQuote']);
  } finally {
    await browser?.close();
    await server.close();
  }
});

for (const engine of [chromium, webkit]) test(`inserted quotes and images leave the caret on one line below them (${engine.name()})`, async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch();
    const page = await browser.newPage();
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        if (command === 'save_file') return { id: crypto.randomUUID(), file_type: 'image/png' };
        throw new Error('Unexpected command: ' + command);
      } } });`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-quotes.html`);
    await page.waitForFunction(() => window.textQuoteTest);
    const results = await page.evaluate(async () => {
      const { editor, owner } = window.textQuoteTest;
      const source = { documentId: 'pdf-one', page: 1, name: 'Lecture.pdf', region: { x: .1, y: .2, width: .5, height: .4 } };
      const file = new File([new Uint8Array([1])], 'quote.png', { type: 'image/png' });
      const inserts = {
        text: position => owner.insertTextQuote(editor, [{ text: 'Quoted', source }], { position }),
        image: position => owner.insertQuote(editor, { id: 'image', moduleId: 'quote-module', kind: 'image', status: 'draft', file, source }, { position }, () => {}, () => {}),
        menu: position => owner.insertImages(editor, [file], position),
        drop: position => owner.insertImages(editor, [file], position, 'drop'),
      };
      const results = {};
      const shape = () => editor.state.doc.content.content.map(node => node.type.name === 'paragraph' ? node.textContent : node.type.name).join(',');
      for (const [name, insert] of Object.entries(inserts)) {
        for (const [where, html] of Object.entries({ end: '<p>Intro</p>', section: '<h1>A</h1><p>Intro</p><h1>B</h1><p>Body</p>', followed: '<p>Intro</p><p>Following</p>', heading: '<p>Intro</p><h1>B</h1><p>Body</p>', blank: '<p>Intro</p><p></p><p>Following</p>' })) {
          editor.commands.setContent(html);
          let position; editor.state.doc.descendants((node, pos) => { if (node.type.name === 'paragraph' && node.textContent === 'Intro') position = pos + node.nodeSize - 1; });
          editor.commands.setTextSelection(position);
          await insert(position);
          editor.commands.insertContent('typed');
          results[`${name} ${where}`] = shape();
        }
      }
      // "Choose section" and "End of note" name a heading instead of a position.
      const byHeading = {
        text: headingId => owner.insertTextQuote(editor, [{ text: 'Quoted', source }], { headingId }),
        image: headingId => owner.insertQuote(editor, { id: 'section', moduleId: 'quote-module', kind: 'image', status: 'draft', file, source }, { headingId }, () => {}, () => {}),
      };
      for (const [name, insert] of Object.entries(byHeading)) {
        for (const [where, headingId] of [['chosen section', 'a'], ['end of note', null]]) {
          editor.commands.setContent({ type: 'doc', content: [
            { type: 'heading', attrs: { level: 1, 'data-toc-id': 'a' }, content: [{ type: 'text', text: 'A' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
            { type: 'heading', attrs: { level: 1, 'data-toc-id': 'b' }, content: [{ type: 'text', text: 'B' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] },
          ] });
          await insert(headingId);
          editor.commands.insertContent('typed');
          results[`${name} ${where}`] = shape();
        }
      }
      return results;
    });
    for (const [name, block] of [['text', 'pdfTextQuote'], ['image', 'image'], ['menu', 'image'], ['drop', 'image']]) {
      assert.equal(results[`${name} end`], `Intro,${block},typed`);
      assert.equal(results[`${name} section`], `heading,Intro,${block},typed,heading,Body`);
      assert.equal(results[`${name} followed`], `Intro,${block},typedFollowing`);
      assert.equal(results[`${name} heading`], `Intro,${block},typed,heading,Body`);
      assert.equal(results[`${name} blank`], `Intro,${block},typed,Following`);
    }
    for (const [name, block] of [['text', 'pdfTextQuote'], ['image', 'image']]) {
      assert.equal(results[`${name} chosen section`], `heading,Intro,${block},typed,heading,Body`);
      assert.equal(results[`${name} end of note`], `heading,Intro,heading,Body,${block},typed`);
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});

for (const engine of [chromium, webkit]) test(`repeated quotes share one final line and inserts keep a line before blocks (${engine.name()})`, async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch();
    const page = await browser.newPage();
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        if (command === 'save_file') return { id: crypto.randomUUID(), file_type: 'image/png' };
        throw new Error('Unexpected command: ' + command);
      } } });`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-quotes.html`);
    await page.waitForFunction(() => window.textQuoteTest);
    const results = await page.evaluate(async () => {
      const { editor, owner } = window.textQuoteTest;
      const source = { documentId: 'pdf-one', page: 1, name: 'Lecture.pdf', region: { x: .1, y: .2, width: .5, height: .4 } };
      const file = new File([new Uint8Array([1])], 'quote.png', { type: 'image/png' });
      const inserts = {
        text: target => owner.insertTextQuote(editor, [{ text: 'Quoted', source }], target),
        image: target => owner.insertQuote(editor, { id: crypto.randomUUID(), moduleId: 'quote-module', kind: 'image', status: 'draft', file, source }, target, () => {}, () => {}),
      };
      const shape = () => editor.state.doc.content.content.map(node => node.type.name === 'paragraph' ? node.textContent : node.type.name).join(',');
      // Past the undo manager's capture window, so each insert is its own step.
      const settle = () => new Promise(resolve => setTimeout(resolve, 600));
      const heading = (id, text) => ({ type: 'heading', attrs: { level: 1, 'data-toc-id': id }, content: [{ type: 'text', text }] });
      const paragraph = text => ({ type: 'paragraph', ...text && { content: [{ type: 'text', text }] } });
      const repeated = {};
      for (const [name, insert] of Object.entries(inserts)) {
        for (const [where, headingId] of [['section', 'a'], ['note', null]]) {
          editor.commands.setContent({ type: 'doc', content: [heading('a', 'A'), paragraph('Intro'), heading('b', 'B'), paragraph('Body')] });
          await settle();
          await insert({ headingId });
          await settle();
          const once = shape();
          await insert({ headingId });
          const twice = shape();
          const caretLine = editor.state.selection.$from.parent.type.name;
          editor.commands.undo();
          repeated[`${name} ${where}`] = { once, twice, caretLine, undone: shape() };
        }
      }
      const blocks = {
        bulletList: '<ul><li><p>Item</p></li></ul>',
        table: '<table><tbody><tr><td><p>Cell</p></td></tr></tbody></table>',
        horizontalRule: '<hr>',
        codeBlock: '<pre><code>code</code></pre>',
        blockquote: '<blockquote><p>Said</p></blockquote>',
        image: '<img src="data:image/png;base64,AAAA">',
      };
      inserts.menu = ({ position }) => owner.insertImages(editor, [file], position);
      const before = {};
      for (const [name, insert] of Object.entries(inserts)) {
        for (const [next, html] of Object.entries(blocks)) {
          editor.commands.setContent(`<p>Intro</p>${html}`);
          editor.commands.setTextSelection(6);
          await settle();
          const start = shape();
          await insert({ position: 6 });
          editor.commands.insertContent('typed');
          const typed = shape();
          while (editor.can().undo() && shape() !== start) editor.commands.undo();
          before[`${name} ${next}`] = { typed, restored: shape() === start };
        }
      }
      return { repeated, before };
    });
    for (const [name, block] of [['text', 'pdfTextQuote'], ['image', 'image']]) {
      assert.deepEqual(results.repeated[`${name} section`], {
        once: `heading,Intro,${block},,heading,Body`, twice: `heading,Intro,${block},${block},,heading,Body`,
        caretLine: 'paragraph', undone: `heading,Intro,${block},,heading,Body`,
      });
      assert.deepEqual(results.repeated[`${name} note`], {
        once: `heading,Intro,heading,Body,${block},`, twice: `heading,Intro,heading,Body,${block},${block},`,
        caretLine: 'paragraph', undone: `heading,Intro,heading,Body,${block},`,
      });
    }
    for (const [key, { typed, restored }] of Object.entries(results.before)) {
      const [name, next] = key.split(' ');
      assert.ok(typed.startsWith(`Intro,${name === 'text' ? 'pdfTextQuote' : 'image'},typed,${next}`), `${key}: ${typed}`);
      assert.ok(restored, `${key}: undo restores the note`);
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});

for (const engine of [chromium, webkit]) test(`several images stay in selection order over one typing line (${engine.name()})`, async () => {
  const { createServer } = browserHarness(import.meta.url);
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await engine.launch();
    const page = await browser.newPage();
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'add_update') return { id: 1, bytes: args.bytes };
        if (command === 'save_file') return { id: crypto.randomUUID(), file_type: 'image/png' };
        throw new Error('Unexpected command: ' + command);
      } } });`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/pdf-text-quotes.html`);
    await page.waitForFunction(() => window.textQuoteTest);
    const results = await page.evaluate(async () => {
      const { editor, owner } = window.textQuoteTest;
      const source = { documentId: 'pdf-one', page: 1, name: 'Lecture.pdf', region: { x: .1, y: .2, width: .5, height: .4 } };
      const files = names => names.map(name => new File([name], name, { type: 'image/png' }));
      const shape = () => editor.state.doc.content.content.map(node =>
        node.type.name === 'paragraph' ? node.textContent : node.type.name === 'image' ? node.attrs.alt : node.type.name).join(',');
      const settle = () => new Promise(resolve => setTimeout(resolve, 600));
      // html, then the text the caret follows and how far into it.
      const places = {
        start: ['<p>Intro</p>', 'Intro', 0], end: ['<p>Intro</p>', 'Intro', 5], empty: ['<p>Intro</p><p></p>', '', 0], middle: ['<p>Intro</p>', 'Intro', 2],
        text: ['<p>Intro</p><p>Following</p>', 'Intro', 5], list: ['<p>Intro</p><ul><li><p>Item</p></li></ul>', 'Intro', 5],
        image: ['<p>Intro</p><img src="data:image/png;base64,AAAA" alt="old">', 'Intro', 5],
        heading: ['<p>Intro</p><h1>B</h1><p>Body</p>', 'Intro', 5],
      };
      const results = {};
      for (const [transfer, batch] of [[undefined, ['a']], ['paste', ['a']], ['drop', ['a']], [undefined, ['a', 'b']], ['paste', ['a', 'b', 'c']], ['drop', ['a', 'b', 'c']], ['drop', ['a', 'b']], ['paste', ['a', 'b']], [undefined, ['a', 'b', 'c']]]) {
        for (const [where, [html, text, offset]] of Object.entries(places)) {
          editor.commands.setContent(html);
          let position; editor.state.doc.descendants((node, pos) => { if (position === undefined && node.type.name === 'paragraph' && node.textContent === text) position = pos + 1 + offset; });
          editor.commands.setTextSelection(position);
          await settle();
          const start = shape();
          await owner.insertImages(editor, files(batch), position, transfer);
          // Type, then paste, as keys would: a selected image must survive both.
          editor.view.someProp('handleTextInput', handle => handle(editor.view, editor.state.selection.from, editor.state.selection.to, 'typed'))
            || editor.view.dispatch(editor.state.tr.insertText('typed'));
          editor.view.pasteText('PASTED');
          const after = shape();
          while (editor.can().undo() && shape() !== start) editor.commands.undo();
          results[`${transfer ?? 'menu'} ${batch.length} ${where}`] = { after, restored: shape() === start };
        }
      }
      // A batch on the line under repeated quotes.
      editor.commands.setContent('<p>Intro</p>');
      for (let i = 0; i < 2; i++) owner.insertTextQuote(editor, [{ text: 'Quoted', source }], { headingId: null });
      await owner.insertImages(editor, files(['a', 'b']), editor.state.selection.from);
      editor.commands.insertContent('typed');
      results.quotes = shape();
      return results;
    });
    const { quotes, ...batches } = results;
    assert.equal(quotes, 'Intro,pdfTextQuote,pdfTextQuote,a,b,typed');
    for (const [key, { after, restored }] of Object.entries(batches)) {
      const [, count, where] = key.split(' ');
      const images = ['a', 'b', 'c'].slice(0, count).join(',');
      const expected = {
        start: `${images},typedPASTEDIntro`, end: `Intro,${images},typedPASTED`, empty: `Intro,${images},typedPASTED`,
        middle: `In,${images},typedPASTEDtro`, text: `Intro,${images},typedPASTEDFollowing`,
        list: `Intro,${images},typedPASTED,bulletList`, image: `Intro,${images},typedPASTED,old`,
        heading: `Intro,${images},typedPASTED,heading,Body`,
      }[where];
      // The editor keeps an empty last paragraph after a final list or image.
      assert.equal(after.replace(/,$/, ''), expected, key);
      assert.ok(restored, `${key}: undo restores the note`);
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});
