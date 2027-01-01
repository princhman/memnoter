import { browserHarness, installTestBridge, waitForEditorSelection } from "./support/browser.mjs";
import { execFileSync } from "node:child_process";
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import * as Y from 'yjs';

const { createServer, webkit } = browserHarness(import.meta.url);
// One server for the whole file: every test still gets its own browser and
// storage, but the app's modules are compiled once.
let server;
before(async () => {
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
});

test('checked-in Swift bridge matches the web protocol', () => {
  execFileSync(process.execPath, [new URL('../../../scripts/generate-bridge-protocol.mjs', import.meta.url).pathname, '--check']);
});

test('Files transfers text and image quotes without overwriting an unfinished note draft', async () => {
  const { exportPdfDraft, importPdfDraft } = await import('../src/editor-host/pdf-draft.ts');
  const { pdfQuoteStore } = await import('../src/lib/pending-pdf-quote.ts');
  const store = pdfQuoteStore('math');
  const source = { documentId: 'book', name: 'Book', page: 2 };
  for (const content of [
    { kind: 'image', file: new File([new Uint8Array([0, 128, 255])], 'Book.png', { type: 'image/png' }), source },
    { kind: 'text', parts: [{ text: 'Theorem', source }] },
  ]) {
    const draft = { id: 'draft', status: 'draft', moduleId: 'math', ...content };
    store.setState(() => draft);
    const payload = await exportPdfDraft('math');
    assert.throws(() => importPdfDraft('other', payload), /destination/);
    store.setState(() => ({ ...draft, id: 'previous' }));
    importPdfDraft('math', payload);
    assert.equal(store.state.id, 'previous');
    store.setState(() => null);
    await Promise.resolve();
    assert.equal(store.state.id, 'draft');
    if (content.kind === 'image') {
      assert.equal(store.state.file.name, 'Book.png');
      assert.deepEqual(await store.state.file.arrayBuffer(), await content.file.arrayBuffer());
      assert.deepEqual(store.state.source, source);
    } else assert.deepEqual(store.state, draft);
    store.setState(() => null);
  }
});

test('native entry installs its API and ready signal before initialization returns', async () => {
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.messages = [];
      window.installTestBridge({ native: message => {
        window.messages.push(message);
        if (message.kind === 'call') queueMicrotask(() => window.__memnoterBridge.resolve(message.id, []));
      } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/editor-startup.html`);
    const startup = await page.evaluate(async () => {
      await import('/src/editor-host/main.tsx');
      return { apiAvailable: typeof window.memnoterEditor?.open === 'function',
        readyEvents: window.messages.filter(message => message.event === 'ready').length };
    });
    assert.deepEqual(startup, { apiAvailable: true, readyEvents: 1 });
  } finally { await browser?.close(); }
});

test('native sidebar reads closed chapters and focuses or adds them only in the requested note', async () => {
  const note = new Y.Doc();
  const heading = (title, id, level = 1) => {
    const node = new Y.XmlElement('heading');
    node.setAttribute('level', level);
    if (id) node.setAttribute('data-toc-id', id);
    if (title) {
      const text = new Y.XmlText();
      text.insert(0, title);
      node.insert(0, [text]);
    }
    return node;
  };
  const fragment = note.getXmlFragment('default');
  fragment.insert(0, [heading('First chapter', 'duplicate'), heading('Subsection', null, 2),
    heading('Second chapter', 'duplicate'), heading('', null)]);
  const saved = Array.from(Y.encodeStateAsUpdate(note));
  const version = Y.encodeStateVector(note);
  fragment.insert(fragment.length, [heading('Synced chapter', 'synced')]);
  const remote = Array.from(Y.encodeStateAsUpdate(note, version));
  note.destroy();
  const future = new Y.Doc();
  future.getXmlFragment('default').insert(0, [new Y.XmlElement('futureBlock')]);
  const newer = Array.from(Y.encodeStateAsUpdate(future));
  future.destroy();
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 430, height: 932 }, hasTouch: true });
    page.on('pageerror', error => console.error(error));
    await page.addInitScript(({ saved, newer }) => {
      window.messages = [];
      window.installTestBridge({ native(message) {
        window.messages.push(message);
        if (message.kind !== 'call') return;
        const { id, command, args } = message;
        queueMicrotask(() => {
          if (command === 'get_content' && args.moduleId === 'unreadable') {
            window.__memnoterBridge.reject(id, 'Missing content');
            return;
          }
          let value = null;
          if (command === 'modules') value = [{ id: 'one', heading_numbering: true }, { id: 'two' }, { id: 'newer' }];
          if (command === 'get_content') value = {
            state: args.moduleId === 'one' ? saved : args.moduleId === 'newer' ? newer : [], updates: [], files: [],
          };
          if (command === 'add_update') value = { id: window.messages.length, bytes: args.bytes };
          if (command === 'set_card_state') value = [{}];
          if (['sync_cards', 'card_schedules', 'unindexed_card_modules', 'unindexed_modules', 'list_documents'].includes(command)) value = [];
          window.__memnoterBridge.resolve(id, value);
        });
      } });
    }, { saved, newer });
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.messages.some(message => message.event === 'ready'));
    const arm = await page.evaluate(async () => {
      const api = window.memnoterEditor;
      window.messages.length = 0;
      const closed = await api.readSidebarSections('one');
      const empty = await api.readSidebarSections('two');
      const newer = await api.readSidebarSections('newer');
      const unreadable = await api.readSidebarSections('unreadable');
      return { closed, empty, newer, unreadable, commands: window.messages.map(message => message.command) };
    });
    assert.deepEqual(arm.closed.sections.map(({ title, number, target }) => [title, number, target.kind]),
      [['First chapter', '1', 'legacy-heading'], ['Second chapter', '2', 'legacy-heading'], ['Untitled section', '3', 'legacy-heading']]);
    assert.deepEqual(arm.empty, { sections: [] });
    assert.match(arm.newer.error, /newer version/);
    assert.match(arm.unreadable.error, /could not be loaded/);
    assert.deepEqual(arm.commands, Array(4).fill('get_content'));
    assert.equal(await page.locator('.tiptap').count(), 0);

    const second = arm.closed.sections[1].target;
    await page.evaluate(() => window.memnoterEditor.setSidebarSectionsTracking(true));
    assert.equal(await page.evaluate(target => window.memnoterEditor.navigateSidebar('one', target), second), 'unavailable');
    await page.evaluate(() => window.memnoterEditor.open('one'));
    const first = page.locator('.tiptap h1').filter({ hasText: 'First chapter' });
    await first.waitFor({ state: 'visible', timeout: 5000 }); // A blocked tap must not replay on open.
    await page.evaluate(() => window.memnoterEditor.setTopInset(60));
    assert.equal(await page.evaluate(target => window.memnoterEditor.navigateSidebar('one', target), second), 'applied');
    await page.waitForFunction(() => {
      const container = document.querySelector('.app-scroll-container');
      const second = [...document.querySelectorAll('.tiptap h1')].find(node => node.textContent.includes('Second chapter'));
      return Math.abs(second.getBoundingClientRect().top - container.getBoundingClientRect().top - 60) < 2;
    });
    assert.equal(await first.isVisible(), false);
    const latest = () => page.evaluate(() => window.messages.findLast(message => message.event === 'sidebarSections').payload);
    const focused = await latest();
    assert.equal(focused.sections.find(section => section.key === focused.focusedKey)?.title, 'Second chapter');

    assert.equal(await page.evaluate(() => window.memnoterEditor.navigateSidebar('one', { kind: 'document' })), 'applied');
    assert.equal(await first.isVisible(), true);
    await page.evaluate(bytes => window.memnoterEditor.applyRemote({
      updates: [{ moduleId: 'one', update: { id: 90, bytes } }], modulesChanged: false, deleted: [], reviewsChanged: false, filesChanged: false,
    }), remote);
    await page.waitForFunction(() => window.messages.findLast(message => message.event === 'sidebarSections')
      .payload.sections.some(section => section.title === 'Synced chapter' && section.number === '4'));

    assert.equal(await page.evaluate(() => window.memnoterEditor.navigateSidebar('one', { kind: 'add' })), 'applied');
    await page.evaluate(() => window.memnoterEditor.setBottomInset(380));
    await page.evaluate(async () => {
      const { editFromCardDot } = await import('/src/lib/card-dot-actions.ts');
      await editFromCardDot(['test-card'], [{ field: 'flag', value: 1 }]);
    });
    const toaster = page.locator('[data-sonner-toaster][data-x-position="right"][data-y-position="bottom"]');
    await toaster.getByText('Flagged red', { exact: true }).waitFor();
    assert.equal(await toaster.evaluate(node => getComputedStyle(node).bottom), '396px');
    const newSection = await latest();
    assert.equal(newSection.sections.find(section => section.key === newSection.focusedKey)?.title, 'Untitled section');
    assert.equal(newSection.sections.length, 5);
    await page.waitForFunction(() => {
      const editor = document.querySelector('.tiptap');
      const container = editor.closest('.app-scroll-container');
      const selection = getSelection();
      const title = [...editor.querySelectorAll('h1')].at(-1);
      return document.activeElement === editor && selection.isCollapsed && title.contains(selection.anchorNode) &&
        title.getBoundingClientRect().bottom < container.getBoundingClientRect().bottom - 380;
    });
    await page.evaluate(() => window.memnoterEditor.exec('undo'));
    await page.waitForFunction(() => window.messages.findLast(message => message.event === 'sidebarSections').payload.sections.length === 4);
    await page.evaluate(() => window.memnoterEditor.navigateSidebar('one', { kind: 'add' }));
    await page.keyboard.insertText('Typed in the new title');
    await page.waitForFunction(() => window.messages.findLast(message => message.event === 'sidebarSections')
      .payload.sections.at(-1).title === 'Typed in the new title');

    // The formatting bar creates a sibling through the editor command, while the
    // native preference can change with the same note still open.
    for (const enabled of [false, true]) {
      await page.evaluate(enabled => window.memnoterEditor.setSidebarSectionsTracking(enabled), enabled);
      assert.equal(await page.evaluate(target => window.memnoterEditor.navigateSidebar('one', target), second), 'applied');
      const headings = page.locator('.tiptap h1');
      const count = await headings.count();
      assert.equal(await page.evaluate(() => window.memnoterEditor.exec('insertSection', { kind: 'sibling' })), true);
      assert.equal(await headings.count(), count + 1);
      const sibling = headings.nth(2);
      assert.equal(await first.isVisible(), enabled, 'Only the enabled preference reveals the whole note');
      const headingId = await sibling.getAttribute('data-toc-id');
      if (enabled) assert.ok(headingId, 'An empty section needs an ID for sidebar navigation');
      else assert.equal(headingId, null);
    }

    await page.evaluate(() => window.memnoterEditor.open('newer'));
    assert.equal(await page.evaluate(() => window.memnoterEditor.navigateSidebar('newer', { kind: 'add' })), 'read-only');
    assert.match((await latest()).error, /newer version/);
  } finally {
    await browser?.close();
  }
});

test('native sidebar reorders sections with their content in open and closed notes', async () => {
  const state = (prefix, ids) => {
    const doc = new Y.Doc();
    const block = (type, text, attrs = {}) => {
      const element = new Y.XmlElement(type);
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
      const content = new Y.XmlText();
      content.insert(0, text);
      element.insert(0, [content]);
      return element;
    };
    doc.getXmlFragment('default').insert(0, [
      block('paragraph', `${prefix} intro`),
      block('heading', `${prefix} first`, { level: 1, 'data-toc-id': ids[0] }),
      block('paragraph', `${prefix} first body`),
      block('heading', `${prefix} second`, { level: 1, 'data-toc-id': ids[1] }),
      block('paragraph', `${prefix} second body`),
      block('heading', `${prefix} subsection`, { level: 2 }),
      block('paragraph', `${prefix} subsection body`),
    ]);
    const bytes = Array.from(Y.encodeStateAsUpdate(doc));
    doc.destroy();
    return bytes;
  };
  const states = { open: state('Open', ['first', 'second']), closed: state('Closed', ['duplicate', 'duplicate']) };
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, hasTouch: true });
    await page.addInitScript(states => {
      window.messages = [];
      const updates = { open: [], closed: [] };
      window.installTestBridge({ native(message) {
        window.messages.push(message);
        if (message.kind !== 'call') return;
        const { id, command, args } = message;
        let value = null;
        if (command === 'modules') value = Object.keys(states).map(id => ({ id, heading_numbering: true }));
        if (command === 'get_content') value = { state: states[args.moduleId], updates: updates[args.moduleId], files: [] };
        if (command === 'add_update') {
          value = { id: window.messages.length, bytes: args.bytes };
          updates[args.moduleId].push(value);
        }
        if (['sync_cards', 'card_schedules', 'unindexed_card_modules', 'unindexed_modules', 'list_documents'].includes(command)) value = [];
        queueMicrotask(() => window.__memnoterBridge.resolve(id, value));
      } });
    }, states);
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.messages.some(message => message.event === 'ready'));
    await page.evaluate(async () => {
      window.memnoterEditor.setSidebarSectionsTracking(true);
      await window.memnoterEditor.open('open');
    });
    const live = () => page.evaluate(() => window.messages.findLast(message => message.event === 'sidebarSections').payload);
    const saved = id => page.evaluate(id => window.memnoterEditor.readSidebarSections(id), id);
    const move = (moduleId, [anchor, heading]) => page.evaluate(move => window.memnoterEditor.reorderSidebarSection(move),
      { moduleId, headingId: heading.key, anchorId: anchor.key, edge: 'before' });
    const entries = snapshot => snapshot.sections.map(({ title, number }) => [title, number]);
    const blocks = () => page.locator('.tiptap > :is(h1, h2, p)').allTextContents();
    const expected = prefix => [`${prefix} intro`, `1\u00a0${prefix} second`, `${prefix} second body`,
      `1.1\u00a0${prefix} subsection`, `${prefix} subsection body`, `2\u00a0${prefix} first`, `${prefix} first body`];
    const reordered = prefix => [[`${prefix} second`, '1'], [`${prefix} first`, '2']];

    const open = await live();
    assert.deepEqual(entries(open), [['Open first', '1'], ['Open second', '2']]);
    await move('open', open.sections);
    assert.deepEqual(await blocks(), expected('Open'));
    assert.deepEqual(entries(await live()), reordered('Open'));
    assert.deepEqual(entries(await saved('open')), reordered('Open'));

    const closed = await saved('closed');
    assert.deepEqual(entries(closed), [['Closed first', '1'], ['Closed second', '2']]);
    assert.ok(closed.sections.every(section => section.target.kind === 'legacy-heading'));
    await move('closed', closed.sections);
    assert.equal(await page.evaluate(() => window.messages.filter(message =>
      message.command === 'add_update' && message.args.moduleId === 'closed').length), 1);
    assert.deepEqual(entries(await saved('closed')), reordered('Closed'));
    assert.deepEqual(await blocks(), expected('Open'));
    assert.equal((await live()).moduleId, 'open');

    await page.evaluate(() => window.memnoterEditor.open('closed'));
    assert.deepEqual(await blocks(), expected('Closed'));
    assert.deepEqual(entries(await live()), reordered('Closed'));
  } finally {
    await browser?.close();
  }
});

test('WK host opens shared editors, publishes state and outline, and persists edits without desktop APIs', async t => {
  let browser;
  try {
    browser = await webkit.launch();
    const context = await browser.newContext({ reducedMotion: "reduce", hasTouch: true });
    const page = await context.newPage();
    if (process.env.SCROLL_TRACE) page.on('console', message => { if (message.text().startsWith('[scroll]')) console.log(message.text()); });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.addInitScript(() => {
      window.__memnoterScrollDebug = true;
      window.messages = [];
      window.installTestBridge({ native: function(message) {
        window.messages.push(message);
        if (message.kind !== 'call') return;
        const { id, command, args } = message;
        let result;
        if (command === 'modules') result = [{ id: 'one' }, { id: 'two' }, { id: 'numbered', heading_numbering: window.numberingEnabled ?? true }];
        else if (command === 'get_content') result = { state: [], updates: [], files: [] };
        else if (command === 'add_update') result = { id: window.messages.length, bytes: args.bytes };
        else if (['sync_cards', 'card_schedules'].includes(command)) result = [];
        else if (command === 'resolve_card_image') result = 'files/keyboard-regression';
        else if (command === 'index_note') result = null;
        else throw Error(`Unexpected command: ${command}`);
        queueMicrotask(() => window.__memnoterBridge.resolve(id, result));
      } });
    });
    await t.test('unfolding a block on iPad preserves the reader scroll and does not focus an old caret', async () => {
      const reader = await context.newPage();
      try {
        await reader.setViewportSize({ width: 1024, height: 768 });
        await reader.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await reader.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await reader.evaluate(() => window.memnoterEditor.open('fold-scroll'));
        await reader.locator('.tiptap').click();
        await reader.locator('.tiptap').evaluate(element => {
          const clipboardData = new DataTransfer();
          clipboardData.setData('text/html', '<p>Old caret</p>' + '<p>Reading above the example</p>'.repeat(45)
            + '<details><summary>Worked example</summary><div data-type="detailsContent"><p>Hidden solution</p></div></details>'
            + '<p>Reading below the example</p>'.repeat(25));
          element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
        });
        await reader.locator('.tiptap p').first().click();
        await reader.locator('.tiptap').evaluate(element => element.blur());
        const toggle = reader.getByRole('button', { name: 'Unfold block', exact: true });
        await toggle.evaluate(element => {
          const container = element.closest('.app-scroll-container');
          container.scrollTop += element.getBoundingClientRect().top - 300;
        });
        const before = await reader.locator('.app-scroll-container').evaluate(element => element.scrollTop);
        assert.ok(before > 500, 'the example starts well below the top of the note');
        await toggle.tap();
        await reader.getByRole('button', { name: 'Fold block', exact: true }).waitFor();
        await reader.waitForTimeout(400);
        const after = await reader.locator('.app-scroll-container').evaluate(element => element.scrollTop);
        assert.ok(Math.abs(after - before) < 2, `Unfold jumped from ${before} to ${after}`);
        assert.equal(await reader.locator('.tiptap').evaluate(element => element === document.activeElement), false);
        assert.equal(await reader.getByText('Hidden solution', { exact: true }).isVisible(), true);
      } finally { await reader.close(); }
    });
    // Exercise real DOM input/selection and the public native occlusion bridge.
    // These cases own visibility and minimum movement, rather than scroll internals.
    for (const [name, scenario] of [
      ['typing, Enter, deletion and paste stay minimally above keyboard plus bar', 'typing'],
      ['formatting bar toggles and growing floating keyboard occlusion preserve the caret', 'insets'],
      ['word selection leaves a visible middle word still and minimally reveals a hidden end', 'selection'],
      ['inserting a final paragraph reveals it without centering', 'paragraph'],
      ['PDF quote insertion at the note end reveals immediately with ordinary motion enabled', 'quote'],
    ]) await t.test(name, async () => {
      const scrollPage = await context.newPage();
      try {
        await scrollPage.setViewportSize({ width: 430, height: 932 });
        await scrollPage.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await scrollPage.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        const moduleId = 'scroll-' + scenario;
        await scrollPage.evaluate(id => window.memnoterEditor.open(id), moduleId);
        await scrollPage.locator('.tiptap').click();
        await scrollPage.keyboard.insertText(('Middle word selection stays here. '.repeat(4) + '\n').repeat(45) + 'Final line');
        const settle = () => scrollPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const geometry = () => scrollPage.evaluate(() => {
          const selection = getSelection();
          const range = selection.getRangeAt(0).cloneRange();
          range.collapse(selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset);
          let rect = range.getBoundingClientRect();
          // WebKit gives an empty paragraph's collapsed range no box.
          if (!rect.height) rect = (selection.focusNode.nodeType === Node.ELEMENT_NODE ? selection.focusNode : selection.focusNode.parentElement).getBoundingClientRect();
          const container = document.querySelector('.app-scroll-container');
          return { scroll: container.scrollTop, top: rect.top, bottom: rect.bottom,
            visibleBottom: container.getBoundingClientRect().bottom - Number(container.dataset.bottomInset || 0) };
        });
        const visible = async (previous, label) => {
          await scrollPage.waitForFunction(() => {
            const selection = getSelection();
            const rect = selection.getRangeAt(0).getBoundingClientRect();
            const container = document.querySelector('.app-scroll-container');
            return !rect.height || rect.bottom <= container.getBoundingClientRect().bottom - Number(container.dataset.bottomInset || 0) - 23;
          });
          await settle();
          const next = await geometry();
          assert.ok(next.bottom <= next.visibleBottom - 24 + 1, `${label}: hidden caret ${JSON.stringify(next)}`);
          if (previous && next.scroll > previous.scroll + 1) {
            assert.ok(next.bottom >= next.visibleBottom - 27, `${label}: centered instead of minimum reveal ${JSON.stringify({ previous, next })}`);
          }
          return next;
        };
        await scrollPage.evaluate(() => window.memnoterEditor.setBottomInset(336 + 76));
        await scrollPage.waitForTimeout(150);
        await visible(null, 'keyboard opening');
        if (scenario === 'typing') {
          // Put the final caret at the visibility boundary before individual input.
          await scrollPage.evaluate(() => {
            const rect = getSelection().getRangeAt(0).getBoundingClientRect();
            const container = document.querySelector('.app-scroll-container');
            container.scrollTop += rect.bottom - (container.getBoundingClientRect().bottom - 412 - 24);
          });
          let previous = await geometry();
          for (const [index, character] of [...'abcdefghijklmnopqrstuvwxyz0123456789'].entries()) {
            await scrollPage.keyboard.type(character);
            previous = await visible(previous, `keystroke ${index}`);
            if (index % 6 === 5) {
              await scrollPage.keyboard.press('Enter');
              previous = await visible(previous, `Enter ${index}`);
            }
          }
          await scrollPage.keyboard.press('Backspace');
          previous = await visible(previous, 'Backspace');
          await scrollPage.keyboard.insertText('Pasted text '.repeat(25));
          await visible(previous, 'paste');
        } else if (scenario === 'insets') {
          for (const inset of [336, 412, 336, 180, 480, 412]) {
            const previous = await geometry();
            await scrollPage.evaluate(inset => window.memnoterEditor.setBottomInset(inset), inset);
            await visible(previous, `occlusion ${inset}`);
            await scrollPage.keyboard.type('x');
            await visible(null, 'typing after inset');
          }
        } else if (scenario === 'selection') {
          const paragraph = scrollPage.locator('.tiptap p').nth(20);
          await paragraph.evaluate(node => {
            const container = node.closest('.app-scroll-container');
            container.scrollTop += node.getBoundingClientRect().top - 220;
          });
          await settle();
          const before = await geometry();
          await paragraph.dblclick({ position: { x: 40, y: 12 } });
          await settle();
          assert.ok((await scrollPage.evaluate(() => getSelection().toString())).length > 0);
          assert.ok(Math.abs((await geometry()).scroll - before.scroll) < 1, 'Double-click jumped away from the middle word');
          // Selection can change under an existing keyboard (e.g. drag handles).
          await paragraph.evaluate(node => {
            const container = node.closest('.app-scroll-container');
            container.scrollTop += node.getBoundingClientRect().top - 560;
            const range = document.createRange();
            const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
            range.setStart(text, 0); range.setEnd(text, 6);
            getSelection().removeAllRanges(); getSelection().addRange(range);
          });
          const hidden = await geometry();
          await settle();
          const after = await geometry();
          const expected = hidden.bottom - (hidden.visibleBottom - 24);
          assert.ok(Math.abs(after.scroll - hidden.scroll - expected) <= 2, `Hidden selection must reveal minimally: ${JSON.stringify({ hidden, after, expected })}`);
        } else if (scenario === 'quote') {
          await scrollPage.emulateMedia({ reducedMotion: 'no-preference' });
          await scrollPage.evaluate(async moduleId => {
            const { pdfQuoteStore } = await import('/src/lib/pending-pdf-quote.ts');
            pdfQuoteStore(moduleId).setState(() => ({ id: 'scroll-quote', moduleId, kind: 'text', status: 'draft',
              parts: [{ text: 'Inserted quote at the very end of the long note. '.repeat(5),
                source: { documentId: 'source-pdf', name: 'Source.pdf', page: 1, region: { x: 0, y: 0, width: 1, height: 1 } } }] }));
          }, moduleId);
          await scrollPage.evaluate(() => { document.querySelector('.app-scroll-container').scrollTop -= 120; });
          await scrollPage.getByRole('button', { name: 'Insert at cursor', exact: true }).click();
          await settle();
          const quote = await scrollPage.locator('.tiptap .node-pdfTextQuote').boundingBox();
          const after = await geometry();
          assert.ok(quote && quote.y >= 0 && quote.y + quote.height <= after.visibleBottom - 23, `Inserted quote hidden: ${JSON.stringify({ quote, after })}`);
          const position = after.scroll;
          await scrollPage.waitForTimeout(180);
          assert.ok(Math.abs((await geometry()).scroll - position) < 1, 'Quote reveal continued animating');
        } else {
          await scrollPage.evaluate(() => { document.querySelector('.app-scroll-container').scrollTop -= 120; });
          const previous = await geometry();
          await scrollPage.keyboard.press('Enter');
          await scrollPage.keyboard.insertText('Inserted final paragraph');
          await visible(previous, 'final insertion');
        }
      } finally { await scrollPage.close(); }
    });
    for (const gesture of ['touch', 'wheel']) await t.test(`${gesture} reading and momentum ignore stale selections and inset reveals`, async () => {
      const reader = await context.newPage();
      try {
        await reader.setViewportSize({ width: 430, height: 932 });
        await reader.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await reader.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await reader.evaluate(() => window.memnoterEditor.open('finger-' + Date.now()));
        await reader.locator('.tiptap').click();
        await reader.keyboard.insertText(Array.from({ length: 100 }, (_, i) => `Field observation ${i}: the river path remains open after the rain.`).join('\n'));
        await reader.waitForTimeout(400);
        const result = await reader.evaluate(async gesture => {
          const c = document.querySelector('.app-scroll-container');
          const editor = document.querySelector('.tiptap');
          // A retained word selection is valid even with the keyboard dismissed.
          const r = document.createRange(); r.selectNodeContents(editor.querySelector('p'));
          getSelection().removeAllRanges(); getSelection().addRange(r); editor.blur();
          await new Promise(resolve => setTimeout(resolve, 200));
          const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
          const writes = [], positions = [];
          const original = c.scrollTo;
          Object.defineProperty(c, 'scrollTop', { configurable: true, get() { return descriptor.get.call(this); }, set(value) { writes.push(value); descriptor.set.call(this, value); } });
          c.scrollTo = function(...args) { writes.push(args); return original.apply(this, args); };
          try {
            if (gesture === 'touch') c.dispatchEvent(new Event('touchstart', { bubbles: true }));
            for (let i = 0; i < 18; i++) {
              if (gesture === 'wheel') c.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 35 }));
              // Stand in for WebKit's compositor scroll, bypassing the writer probe.
              descriptor.set.call(c, 400 + i * 35);
              c.dispatchEvent(new Event('scroll'));
              if (i === 4 && gesture === 'touch') {
                c.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerType: 'touch' }));
                document.dispatchEvent(new Event('touchend', { bubbles: true }));
              }
              window.memnoterEditor.setBottomInset(i % 2 ? 0 : 76);
              document.dispatchEvent(new Event('selectionchange'));
              window.dispatchEvent(new Event('resize'));
              await new Promise(resolve => setTimeout(resolve, 35));
              positions.push(c.scrollTop);
            }
            await new Promise(resolve => setTimeout(resolve, 450));
            positions.push(c.scrollTop);
            return { writes, positions };
          } finally { delete c.scrollTop; c.scrollTo = original; }
        }, gesture);
        assert.deepEqual(result.writes, [], `Reader gesture triggered programmatic writes: ${JSON.stringify(result)}`);
        assert.ok(result.positions.every((value, i, values) => i === 0 || value >= values[i - 1]), `Reading reversed direction: ${result.positions}`);
      } finally { await reader.close(); }
    });
    await t.test('late Mermaid rendering above the viewport preserves the reading line through momentum', async () => {
      const reader = await context.newPage();
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      try {
        await reader.setViewportSize({ width: 430, height: 932 });
        await reader.route(/pele/, async route => { await gate; await route.continue(); });
        await reader.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await reader.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await reader.evaluate(() => window.memnoterEditor.open('lazy-finger'));
        await reader.locator('.tiptap').click();
        // The public editor receives a real rich clipboard document.
        await reader.evaluate(() => {
          const clipboardData = new DataTransfer();
          clipboardData.setData('text/html', '<p>Trail survey</p><pre><code class="language-mermaid">graph TD\nA[Trailhead] --&gt; B[River]\nB --&gt; C[Bridge]\nC --&gt; D[Camp]\nD --&gt; E[Summit]</code></pre>' + Array.from({ length: 90 }, (_, i) => `<p>Reading anchor ${i}: water levels and route observations.</p>`).join(''));
          document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
        });
        await reader.locator('.mermaid-block').waitFor();
        await reader.evaluate(() => {
          document.querySelector('.tiptap').blur();
          const c = document.querySelector('.app-scroll-container');
          c.dispatchEvent(new Event('touchstart', { bubbles: true }));
          c.scrollTop = 650;
          window.readingAnchor = [...document.querySelectorAll('.tiptap p')].find(p => p.getBoundingClientRect().top > 100);
          window.anchorBefore = window.readingAnchor.getBoundingClientRect().top;
          document.dispatchEvent(new Event('touchend', { bubbles: true }));
        });
        release();
        // Continue momentum while the renderer completes; layout must stay still.
        const samples = [];
        for (let i = 0; i < 15; i++) {
          samples.push(await reader.evaluate(() => {
            document.querySelector('.app-scroll-container').dispatchEvent(new Event('scroll'));
            return window.readingAnchor.getBoundingClientRect().top - window.anchorBefore;
          }));
          await reader.waitForTimeout(40);
        }
        await reader.locator('.mermaid-preview svg').waitFor();
        samples.push(await reader.evaluate(() => window.readingAnchor.getBoundingClientRect().top - window.anchorBefore));
        assert.ok(samples.every(delta => Math.abs(delta) <= 1), `Lazy diagram shifted the reading line: ${samples}`);
      } finally { release(); await reader.close(); }
    });
    // Saved native preferences are untrusted across app upgrades. A bad caret
    // or missing heading must not turn a successful content read into failure.
    for (const saved of [
      { anchor: "invalid", head: 1, scrollTop: 0, focusedSection: null },
      { anchor: 1, head: 1, scrollTop: 0, focusedSection: 999999, foldedSections: ["deleted-heading"] },
    ]) {
      const recovery = await context.newPage();
      await recovery.addInitScript(saved => {
        window.__memnoterViewState = { viewByModule: { one: saved } };
      }, saved);
      await recovery.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
      await recovery.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
      await recovery.evaluate(() => window.memnoterEditor.open('one'));
      await recovery.locator('.tiptap[contenteditable=true]').click();
      await recovery.keyboard.type('Recovered editor');
      assert.ok((await recovery.locator('.tiptap').textContent()).includes('Recovered editor'));
      await recovery.evaluate(() => window.memnoterEditor.flush());
      const view = await recovery.evaluate(() => window.messages.filter(m => m.event === 'viewState').at(-1).payload.viewByModule.one);
      assert.equal(view.focusedSection, null);
      assert.deepEqual(view.foldedSections, []);
      await recovery.close();
    }
    await t.test('touch focus cannot reveal a retained caret before the delayed tap hit-test', async () => {
      const tapPage = await context.newPage();
      try {
        await tapPage.setViewportSize({ width: 414, height: 896 });
        await tapPage.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await tapPage.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await tapPage.evaluate(() => window.memnoterEditor.open('delayed-tap'));
        await tapPage.locator('.tiptap').click();
        await tapPage.keyboard.insertText(Array.from({ length: 70 }, (_, i) => `Line ${i + 1} keyboard opening verification`).join('\n'));
        await tapPage.evaluate(() => {
          document.activeElement.blur();
          document.querySelector('.app-scroll-container').scrollTop = 0;
        });
        await tapPage.waitForTimeout(150);
        const target = await tapPage.evaluate(() => {
          const editor = document.querySelector('.tiptap');
          const container = editor.closest('.app-scroll-container');
          // Standalone WebKit may pan on HTMLElement.focus itself. Establish
          // focus before the reader position; inject iOS's later notification
          // separately so this case isolates our reveal writers.
          editor.focus({ preventScroll: true });
          container.scrollTop = 0;
          const line = [...editor.querySelectorAll('p')].find(p => {
            const r = p.getBoundingClientRect(); return r.top > innerHeight * 0.75 && r.bottom < innerHeight - 30;
          });
          const range = document.createRange();
          range.setStart(line.firstChild, 16); range.setEnd(line.firstChild, 17);
          const box = range.getBoundingClientRect();
          const x = box.left + 1, y = box.top + box.height / 2;
          const hit = document.caretRangeFromPoint(x, y);
          // iOS emits focus between pointerup and compatibility mouse/click
          // events, while the DOM still contains the old offscreen selection.
          // Reproduce that observed ordering; leave final placement to WebKit.
          const before = container.scrollTop;
          editor.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y }));
          editor.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y }));
          editor.dispatchEvent(new FocusEvent('focus'));
          return { x, y, text: hit.startContainer.textContent, offset: hit.startOffset, scroll: before };
        });
        await tapPage.waitForTimeout(60);
        assert.equal(await tapPage.locator('.app-scroll-container').evaluate(c => c.scrollTop), target.scroll,
          'focus must not move content before WebKit resolves the tap');
        await tapPage.mouse.click(target.x, target.y);
        const readSelection = () => tapPage.evaluate(() => ({ text: getSelection().focusNode.textContent, offset: getSelection().focusOffset }));
        assert.deepEqual(await readSelection(), { text: target.text, offset: target.offset }, 'WebKit must hit the original character');
        for (const inset of [80, 180, 336, 412]) {
          await tapPage.evaluate(inset => window.memnoterEditor.setBottomInset(inset), inset);
          await tapPage.waitForTimeout(30);
        }
        await tapPage.waitForTimeout(250);
        assert.deepEqual(await readSelection(), { text: target.text, offset: target.offset }, 'inset reveal preserves the tapped character');
        const geometry = await tapPage.evaluate(() => {
          const c = document.querySelector('.app-scroll-container');
          return { bottom: getSelection().getRangeAt(0).getBoundingClientRect().bottom,
            limit: c.getBoundingClientRect().bottom - 412 - 24 };
        });
        assert.ok(Math.abs(geometry.bottom - geometry.limit) <= 2, `tap reveals minimally: ${JSON.stringify(geometry)}`);
        // Repeated focus notifications must preserve an already placed selection.
        await tapPage.evaluate(() => {
          const editor = document.querySelector('.tiptap');
          editor.dispatchEvent(new FocusEvent('focus'));
          editor.dispatchEvent(new FocusEvent('focus'));
        });
        await tapPage.waitForTimeout(60);
        assert.deepEqual(await readSelection(), { text: target.text, offset: target.offset });
      } finally { await tapPage.close(); }
    });
    // A blurred editor can retain a completely different model caret. Start
    // with the last line near the bottom and tap before native reports occlusion.
    for (const [device, width, height, keyboard] of [['iPhone 11', 414, 896, 336], ['iPad', 820, 1180, 400]]) {
      for (const scenario of ['last caret', 'bar-only line', 'below end', 'late opening', 'visible line']) {
        await t.test(`${device}: hidden keyboard tap ${scenario} reveals once with trailing room`, async () => {
          const tapPage = await context.newPage();
          try {
            await tapPage.setViewportSize({ width, height });
            await tapPage.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
            await tapPage.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
            await tapPage.evaluate(() => window.memnoterEditor.open('tap-opening'));
            await tapPage.locator('.tiptap').click();
            await tapPage.keyboard.insertText(Array.from({ length: 70 }, (_, i) => `Line ${i + 1} keyboard opening verification`).join('\n'));
            // Retain a stale caret at the start before dismissing the keyboard.
            await tapPage.keyboard.press('Control+Home');
            await tapPage.evaluate(() => {
              document.activeElement.blur();
              window.memnoterEditor.setBottomInset(0);
              const container = document.querySelector('.app-scroll-container');
              const end = document.querySelector('.tiptap').getBoundingClientRect().bottom;
              container.scrollTop += end - container.getBoundingClientRect().bottom + 24;
            });
            await tapPage.waitForTimeout(100);
            const target = await tapPage.evaluate(({ scenario, height, keyboard }) => {
              const container = document.querySelector('.app-scroll-container');
              let line = document.querySelector('.tiptap p:last-child');
              if (scenario === 'bar-only line' || scenario === 'visible line') {
                line = [...document.querySelectorAll('.tiptap p')].find(p => {
                  const r = p.getBoundingClientRect();
                  return scenario === 'bar-only line' ? r.top > height - keyboard - 76 && r.bottom < height - keyboard - 24
                    : r.top > height - keyboard - 180 && r.bottom < height - keyboard - 120;
                });
              }
              const range = document.createRange();
              range.selectNodeContents(line);
              const box = range.getClientRects()[0];
              const y = scenario === 'below end' ? document.querySelector('.tiptap').getBoundingClientRect().bottom + 8 : box.top + box.height / 2;
              window.tapScrolls = [container.scrollTop];
              container.addEventListener('scroll', () => {
                if (container.scrollTop !== window.tapScrolls.at(-1)) window.tapScrolls.push(container.scrollTop);
              });
              const x = box.left + 65;
              const hit = document.caretRangeFromPoint(x, y);
              return { x, y, hitText: hit.startContainer.textContent,
                before: container.scrollTop, max: container.scrollHeight - container.clientHeight };
            }, { scenario, height, keyboard });
            const trailing = target.max - target.before + 24;
            assert.ok(Math.abs(trailing - (height - 16) * 0.8) < 6, `last line has Mac scroll range: ${trailing}`);
            if (scenario === 'last word') await tapPage.mouse.dblclick(target.x, target.y);
            else await tapPage.touchscreen.tap(target.x, target.y);
            const placed = await tapPage.evaluate(() => ({ text: getSelection().focusNode.textContent, offset: getSelection().focusOffset }));
            if (scenario === 'late opening') await tapPage.waitForTimeout(450);
            const steps = scenario === 'stepped opening' ? [80, 180, keyboard, keyboard + 76] : [keyboard + 76];
            if (scenario === 'stepped opening') {
              // Schedule the animation in the browser. Round trips through Node
              // can stretch a 30ms gap past the production 100ms quiet window.
              await tapPage.evaluate(async steps => {
                for (const inset of steps) {
                  window.memnoterEditor.setBottomInset(inset);
                  await new Promise(resolve => setTimeout(resolve, 30));
                }
              }, steps);
              await tapPage.waitForFunction(() => {
                const container = document.querySelector('.app-scroll-container');
                const rect = getSelection().getRangeAt(0).getClientRects()[0];
                const limit = container.getBoundingClientRect().bottom - Number(container.dataset.bottomInset) - 24;
                return rect && rect.bottom <= limit + 1 && rect.bottom >= limit - 2;
              });
            } else {
              for (const inset of steps) {
                await tapPage.evaluate(inset => window.memnoterEditor.setBottomInset(inset), inset);
                await tapPage.waitForTimeout(30);
              }
              await tapPage.waitForTimeout(250);
            }
            const result = await tapPage.evaluate(() => {
              const container = document.querySelector('.app-scroll-container');
              const selection = getSelection();
              const range = selection.rangeCount ? selection.getRangeAt(0) : null;
              const rect = range?.getClientRects()[0];
              return { focused: document.activeElement === document.querySelector('.tiptap'),
                text: selection.toString(), node: (selection.focusNode?.parentElement?.closest('p') ?? selection.focusNode)?.textContent,
                end: selection.focusOffset, collapsed: selection.isCollapsed,
                bottom: rect?.bottom, limit: container.getBoundingClientRect().bottom - Number(container.dataset.bottomInset) - 24,
                max: container.scrollHeight - container.clientHeight, scroll: container.scrollTop, movements: window.tapScrolls };
            });
            assert.equal(result.focused, true, `tap must focus editor: ${JSON.stringify(result)}`);
            assert.ok(result.node?.includes(['bar-only line', 'visible line'].includes(scenario) ? 'keyboard opening' : 'Line 70'), `tap must retain intended line: ${JSON.stringify(result)}`);
            if (!['last word', 'below end'].includes(scenario)) {
              assert.equal(result.node, target.hitText, 'tap must hit the original text');
              // Touch hit-testing can snap to a word boundary rather than the
              // nearest glyph. Preserve WebKit's placed offset through layout.
              assert.equal(result.end, placed.offset, 'occlusion must preserve WebKit’s placed character');
              assert.equal(result.node, placed.text);
            }
            if (scenario === 'last word') assert.ok(result.text.length > 0, 'double tap selects word');
            if (scenario === 'below end') assert.equal(result.end, result.node.length, 'blank area places caret at note end');
            assert.ok(result.bottom <= result.limit + 1, `caret is covered: ${JSON.stringify(result)}`);
            if (scenario !== 'visible line') assert.ok(result.bottom >= result.limit - 2, `reveal must be minimal: ${JSON.stringify(result)}`);
            const growth = result.max - target.max;
            assert.ok(Math.abs(growth - steps.at(-1) * 0.2) < 3, `keyboard leaves 80% of visible height below the note: ${growth}`);
            assert.ok(result.movements.length <= (scenario === 'visible line' ? 1 : 2), `one tap must move at most once: ${JSON.stringify(result)}`);
            assert.ok(result.movements.every((v, i, values) => i === 0 || v >= values[i - 1]), 'no reverse correction');
          } finally { await tapPage.close(); }
        });
      }
    }
    await t.test('Todo capture reads the selected text and heading without moving the caret or scroll', async () => {
      const capture = await context.newPage();
      await capture.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
      await capture.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
      await capture.evaluate(() => window.memnoterEditor.open('one'));
      const result = await capture.evaluate(() => {
        const node = document.querySelector('.tiptap');
        const editor = node.editor;
        editor.commands.setContent('<h1>Induction</h1><p>Read examples together</p>');
        const start = editor.state.doc.firstChild.nodeSize + 1;
        editor.commands.setTextSelection({ from: start, to: start + 'Read examples'.length });
        const scroll = node.closest('.app-scroll-container');
        const before = [editor.state.selection.toJSON(), editor.getJSON(), scroll?.scrollTop];
        const todo = window.memnoterEditor.readTodoCapture('one', 'Logic');
        const after = [editor.state.selection.toJSON(), editor.getJSON(), scroll?.scrollTop];
        return { before, todo, after };
      });
      assert.equal(result.todo.title, 'Read examples');
      assert.equal(result.todo.source?.label, 'Logic / Induction');
      assert.ok(result.todo.source?.heading_id);
      assert.deepEqual(result.after, result.before);
      await capture.close();
    });
    await t.test('numbering in the note and native outline follows module preferences and the whole document', async () => {
      const numbered = await context.newPage();
      await numbered.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
      await numbered.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
      await numbered.evaluate(() => window.memnoterEditor.open('numbered'));
      await numbered.locator('.tiptap').click();
      for (const [level, title] of [[1, 'Parent'], [2, 'Nested'], [1, 'Second']]) {
        await numbered.evaluate(level => window.memnoterEditor.exec('heading', { level }), level);
        await numbered.keyboard.type(title);
        await numbered.keyboard.press('Enter');
      }
      const outline = () => numbered.evaluate(() => window.messages.filter(m => m.event === 'outline').at(-1).payload.headings);
      assert.deepEqual((await outline()).map(h => h.number), ['1', '1.1', '2']);
      assert.deepEqual(await numbered.locator('.heading-number').allTextContents(), ['1 ', '1.1 ', '2 ']);
      const second = (await outline())[2].id;
      await numbered.evaluate(id => window.memnoterEditor.exec('focusSection', { id }), second);
      assert.deepEqual((await outline()).map(h => h.number), ['2'], 'focus preserves the full-document chapter number');
      await numbered.evaluate(() => window.memnoterEditor.exec('showDocument'));
      const parent = (await outline())[0].id;
      await numbered.evaluate(id => window.memnoterEditor.exec('focusSection', { id }), parent);
      assert.deepEqual((await outline()).map(h => h.number), ['1', '1.1']);
      await numbered.evaluate(id => window.memnoterEditor.exec('foldCurrentSection'), parent);
      assert.equal((await outline()).at(-1).number, '1');
      await numbered.evaluate(() => window.memnoterEditor.exec('showDocument'));
      for (const enabled of [false, true]) {
        await numbered.evaluate(async enabled => {
          window.numberingEnabled = enabled;
          await window.memnoterEditor.refreshModules();
        }, enabled);
        await numbered.waitForFunction(enabled => !!document.querySelector('.heading-number') === enabled, enabled);
        assert.equal((await outline()).at(-1).number, enabled ? '2' : null);
      }
      await numbered.close();
    });
    await t.test('native Contents jumps to a foldable block and reveals its heading', async () => {
      const page = await context.newPage();
      try {
        await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await page.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await page.evaluate(() => window.memnoterEditor.open('outline-blocks'));
        await page.locator('.tiptap').evaluate(node => {
          const text = text => [{ type: 'text', text }];
          const heading = title => ({ type: 'heading', attrs: { level: 1, 'data-toc-id': title }, content: text(title) });
          const block = (title, nested) => ({ type: 'details', content: [
            { type: 'detailsSummary', content: text(title) },
            { type: 'detailsContent', content: [{ type: 'paragraph' }, ...(nested ? [nested] : [])] },
          ] });
          node.editor.commands.setContent({ type: 'doc', content: [
            block('Before headings'), heading('First'),
            ...Array.from({ length: 30 }, () => ({ type: 'paragraph', content: text('Before target') })),
            block('Target', block('Nested block')),
            heading('Second'), block('Other block'),
          ] });
        });
        const outline = () => page.evaluate(() => window.messages.findLast(m => m.event === 'outline').payload.allHeadings);
        await page.waitForFunction(() => window.messages.findLast(m => m.event === 'outline')?.payload.allHeadings[1]?.blocks);
        const headings = await outline();
        assert.deepEqual(headings.map(h => h.blocks.map(block => block.text)), [['Target'], ['Other block']]);
        const exec = (command, args) => page.evaluate(({ command, args }) => window.memnoterEditor.exec(command, args), { command, args });
        const [first, second] = headings;
        await exec('fold', { id: first.id });
        await exec('fold', { id: second.id });
        await exec('focusSection', { id: second.id });
        assert.equal(await exec('scrollToOutlineBlock', { headingId: first.id, ...first.blocks[0] }), true);
        const result = await page.locator('.tiptap').evaluate(node => ({
          caret: node.editor.state.selection.$from.parent.textContent,
          focus: window.messages.findLast(m => m.event === 'state').payload.focusedSectionId,
        }));
        assert.deepEqual(result, { caret: 'Target', focus: null });
        assert.deepEqual((await outline()).map(h => h.folded), [false, true]);
        await page.waitForFunction(() => {
          const summary = [...document.querySelectorAll('.foldable-block summary')].find(node => node.textContent === 'Target');
          const container = document.querySelector('.app-scroll-container');
          if (!summary || !container) return false;
          const top = container.getBoundingClientRect().top + container.clientTop + Number(container.dataset.topInset ?? 0);
          return Math.abs(summary.closest('.foldable-block').getBoundingClientRect().top - top) < 2;
        });
      } finally { await page.close(); }
    });
    await t.test('read-only Contents navigation works during an exclusive write while mutations stay blocked', async () => {
      const readOnly = await context.newPage();
      await readOnly.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
      await readOnly.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
      await readOnly.evaluate(() => window.memnoterEditor.open('one'));
      await readOnly.locator('.tiptap').click();
      await readOnly.evaluate(() => window.memnoterEditor.exec('heading', { level: 1 }));
      await readOnly.keyboard.type('Read-only heading');
      const headingText = await readOnly.locator('.tiptap h1').textContent();
      await readOnly.evaluate(async () => {
        const { exclusiveWrite } = await import('/src/lib/write-lifecycle.ts');
        window.write = exclusiveWrite(() => new Promise(resolve => { window.releaseWrite = resolve; }));
      });
      await readOnly.waitForFunction(() => !!window.releaseWrite);
      const result = await readOnly.evaluate(() => {
        const id = window.messages.filter(m => m.event === 'outline').at(-1).payload.headings[0].id;
        return {
          scroll: window.memnoterEditor.exec('scrollToHeading', { id }),
          focus: window.memnoterEditor.exec('focusSection', { id }),
          focused: window.messages.filter(m => m.event === 'state').at(-1).payload.focusedSectionId,
          show: window.memnoterEditor.exec('showDocument'),
          cleared: window.messages.filter(m => m.event === 'state').at(-1).payload.focusedSectionId,
          find: window.memnoterEditor.exec('find', { text: 'heading' }),
          mutate: window.memnoterEditor.exec('heading', { level: 2 }), id,
        };
      });
      await readOnly.evaluate(async () => { releaseWrite(); await window.write; });
      assert.equal(result.scroll, true);
      assert.equal(result.focus, true);
      assert.equal(result.focused, result.id);
      assert.equal(result.show, true);
      assert.equal(result.cleared, null);
      assert.equal(result.find, true);
      assert.equal(result.mutate, false);
      assert.equal(await readOnly.locator('.tiptap h1').textContent(), headingText);
      await readOnly.close();
    });
    await t.test('native review reveal selects the whole block when no sentence punctuation exists', async () => {
      const reveal = await context.newPage();
      try {
        await reveal.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await reveal.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await reveal.evaluate(() => window.memnoterEditor.open('reveal'));
        await reveal.locator('.tiptap').click();
        await reveal.keyboard.insertText('First {{Paris}} then {{London}}');
        const cardId = await reveal.locator('[data-card-id]').getAttribute('data-card-id');
        await reveal.evaluate(id => window.memnoterEditor.revealCard('reveal', `${id}:c2`), cardId);
        await reveal.waitForFunction(() => getSelection()?.toString() === 'First {{Paris}} then {{London}}');
      } finally { await reveal.close(); }
    });
    // A native sync receipt must merge into the live Y.Doc while a draft is
    // still being edited, without replacing its DOM selection or local text.
    const synced = await context.newPage();
    await synced.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await synced.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
    await synced.evaluate(() => window.memnoterEditor.open('two'));
    await synced.locator('.tiptap').click();
    await synced.keyboard.type('Local draft');
    const selectionBefore = await synced.evaluate(() => window.getSelection().focusOffset);
    await synced.evaluate(async () => {
      const Y = await import('/node_modules/yjs/dist/yjs.mjs');
      const remote = new Y.Doc();
      const paragraph = new Y.XmlElement('paragraph');
      const text = new Y.XmlText();
      text.insert(0, 'Remote paragraph'); paragraph.insert(0, [text]);
      remote.getXmlFragment('default').insert(0, [paragraph]);
      window.memnoterEditor.applyRemote({ updates: [{ moduleId: 'two', update: { id: 100000, bytes: [...Y.encodeStateAsUpdate(remote)] } }], modulesChanged: false, deleted: [], reviewsChanged: false, filesChanged: false });
    });
    await synced.waitForFunction(() => document.querySelector('.tiptap').textContent.includes('Remote paragraph'));
    assert.ok((await synced.locator('.tiptap').textContent()).includes('Local draft'));
    assert.equal(await synced.evaluate(() => window.getSelection().focusOffset), selectionBefore);
    await synced.keyboard.type('!');
    assert.ok((await synced.locator('.tiptap').textContent()).includes('Local draft!'));
    await synced.evaluate(() => window.memnoterEditor.flush());
    await synced.close();
    await page.addInitScript(() => { window.__memnoterViewState = { skipCardsCreatedToday: true }; });
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.messages.some(message => message.event === 'ready'));
    assert.deepEqual(await page.evaluate(async () => {
      const { appStore } = await import('/src/lib/store.ts');
      const initial = appStore.state.skipCardsCreatedToday;
      window.__memnoterBridge.emit('editorPreferences', { learnAhead: true, autoCorrectPastedImages: true });
      const prefs = [appStore.state.learnAhead, appStore.state.autoCorrectPastedImages];
      window.__memnoterBridge.emit('editorPreferences', { learnAhead: false, autoCorrectPastedImages: false });
      window.__memnoterBridge.emit('skip-cards-created-today', true);
      const enabled = appStore.state.skipCardsCreatedToday;
      window.__memnoterBridge.emit('skip-cards-created-today', false);
      return [initial, enabled, appStore.state.skipCardsCreatedToday, ...prefs, appStore.state.learnAhead, appStore.state.autoCorrectPastedImages];
    }), [false, true, false, true, true, false, false], 'native settings control review and pasted images');
    await page.evaluate(() => window.memnoterEditor.open('one'));
    await page.locator('.tiptap[contenteditable=true]').waitFor();
    assert.equal(await page.locator('header, aside, nav').count(), 0);
    await page.evaluate(() => {
      window.memnoterEditor.focus();
      window.memnoterEditor.exec('heading', { level: 2 });
    });
    await page.waitForFunction(() => window.messages.some(message => message.event === 'outline' && message.payload.headings.some(heading => heading.level === 1)));
    // The exec boundary must reveal only the requested section, move a stale
    // caret into it, and preserve its screen position when restoring the note.
    await page.locator('.tiptap').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.evaluate(() => window.memnoterEditor.exec('heading', { level: 1 }));
    await page.keyboard.type('First');
    await page.evaluate(() => window.memnoterEditor.exec('heading', { level: 1 }));
    await page.keyboard.press('Enter');
    await page.keyboard.type('First body');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.memnoterEditor.exec('heading', { level: 1 }));
    await page.keyboard.type('Second');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.memnoterEditor.exec('heading', { level: 2 }));
    await page.keyboard.type('Child');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Child body');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('Tail '.repeat(2000));
    await page.keyboard.press('ArrowLeft');
    // Real WebKit layout: the last caret must clear native occlusion, and an
    // already visible caret must not move the reader on subsequent typing.
    await page.evaluate(() => {
      document.querySelector('.app-scroll-container').scrollTop = 0;
      window.memnoterEditor.setBottomInset(300);
    });
    await page.waitForFunction(() => {
      const range = window.getSelection().getRangeAt(0).cloneRange();
      range.collapse(false);
      const caret = range.getBoundingClientRect();
      const container = document.querySelector('.app-scroll-container');
      return caret.height > 0 && container.scrollTop > 0 && caret.bottom <= container.getBoundingClientRect().bottom - 324 + 1 && caret.top >= 0;
    });
    const visibleScroll = await page.locator('.app-scroll-container').evaluate(node => node.scrollTop);
    assert.ok(visibleScroll > 0);
    await page.keyboard.type('x');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(Math.abs(await page.locator('.app-scroll-container').evaluate(node => node.scrollTop) - visibleScroll) < 1);
    // Reuse this page/browser: Enter at the end of a long note must keep a
    // visible caret still, and reveal an occluded caret to the visible edge with clearance.
    const settleScroll = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const caretGeometry = () => page.evaluate(() => {
      const range = window.getSelection().getRangeAt(0).cloneRange();
      range.collapse(false);
      const rect = range.getBoundingClientRect();
      const container = document.querySelector('.app-scroll-container');
      const top = container.getBoundingClientRect().top + container.clientTop + Number(container.dataset.topInset ?? 0);
      const bottom = container.getBoundingClientRect().top + container.clientTop + container.clientHeight - Number(container.dataset.bottomInset ?? 0);
      return { scroll: container.scrollTop, caret: (rect.top + rect.bottom) / 2, bottom: rect.bottom, visibleBottom: bottom, top };
    });
    await page.evaluate(() => window.memnoterEditor.setTopInset(60));
    await page.locator('.tiptap p').filter({ hasText: 'Tail ' }).evaluate(node => {
      const range = document.createRange();
      range.setStart(node.firstChild, 4000);
      range.collapse(true);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await settleScroll();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Tail Visible caret');
    await settleScroll();
    const beforeEnter = await caretGeometry();
    await page.keyboard.press('Enter');
    await settleScroll();
    const afterEnter = await caretGeometry();
    assert.ok(Math.abs(afterEnter.scroll - beforeEnter.scroll) < 1, JSON.stringify({ beforeEnter, afterEnter }));
    // Move the reader while leaving the selection in place, then type Enter.
    await page.evaluate(() => {
      const range = window.getSelection().getRangeAt(0).cloneRange();
      range.collapse(false);
      const container = document.querySelector('.app-scroll-container');
      const bottom = container.getBoundingClientRect().bottom - Number(container.dataset.bottomInset);
      container.scrollTop += range.getBoundingClientRect().bottom - bottom - 60;
    });
    await page.keyboard.press('Enter');
    await settleScroll();
    const revealed = await caretGeometry();
    assert.ok(revealed.bottom <= revealed.visibleBottom - 23 && revealed.bottom >= revealed.visibleBottom - 27, JSON.stringify(revealed));
    await page.evaluate(() => window.memnoterEditor.setTopInset(0));
    await page.evaluate(() => window.memnoterEditor.setBottomInset(0));
    const focus = await page.evaluate(() => {
      const outline = window.messages.filter(m => m.event === 'outline').at(-1).payload.headings;
      const first = outline.find(h => h.text === 'First');
      const child = outline.find(h => h.text === 'Child');
      window.memnoterEditor.exec('focusSection', { id: first.id });
      const firstVisible = [...document.querySelectorAll('.tiptap > *')].filter(n => n.getBoundingClientRect().height).map(n => n.textContent).filter(t => t && !t.startsWith('Tail '));
      window.memnoterEditor.exec('focusSection', { id: child.id });
      const state = window.messages.filter(m => m.event === 'state').at(-1).payload;
      const visible = [...document.querySelectorAll('.tiptap > *')].filter(n => n.getBoundingClientRect().height).map(n => n.textContent).filter(t => t && !t.startsWith('Tail '));
      const heading = document.querySelector(`[data-toc-id="${child.id}"]`);
      const before = heading.getBoundingClientRect().top;
      window.memnoterEditor.exec('showDocument');
      return { firstVisible, visible, caret: state.headingId, id: child.id, path: state.focusedSectionPath,
        cleared: window.messages.filter(m => m.event === 'state').at(-1).payload.focusedSectionId,
        top: before - document.querySelector('.app-scroll-container').getBoundingClientRect().top,
        delta: heading.getBoundingClientRect().top - before };
    });
    assert.deepEqual(focus.firstVisible, ['First', 'First body']);
    assert.deepEqual(focus.visible, ['Child', 'Child body']);
    assert.equal(focus.caret, focus.id);
    assert.deepEqual(focus.path.map(c => [c.title, c.level]), [["Second", 1], ["Child", 2]]);
    assert.equal(focus.path.at(-1).id, focus.id);
    assert.equal(focus.cleared, null);
    assert.ok(Math.abs(focus.top) < 1, `Focused heading top: ${focus.top}`);
    assert.ok(Math.abs(focus.delta) < 1);
    // Empty headings have no TOC ID. They still belong in the native focus
    // path, whose IDs must decode as strings and be usable by focusSection.
    await page.locator('.tiptap h1').filter({ hasText: 'Second' }).evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      node.closest('.tiptap').focus();
    });
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.memnoterEditor.exec('heading', { level: 1 }));
    const emptyAncestor = await page.evaluate(() => {
      const headings = window.messages.filter(m => m.event === 'outline').at(-1).payload.headings;
      const child = headings.find(h => h.text === 'Child');
      window.memnoterEditor.exec('focusSection', { id: child.id });
      return window.messages.filter(m => m.event === 'state').at(-1).payload;
    });
    assert.ok(emptyAncestor.focusedSectionPath.every(c => typeof c.id === 'string'));
    await page.locator('.tiptap p').filter({ hasText: 'Child body' }).click();
    const currentFocus = await page.evaluate(() => {
      window.memnoterEditor.exec('showDocument');
      const before = window.messages.filter(m => m.event === 'state').length;
      const result = window.memnoterEditor.exec('focusCurrentSection');
      const states = window.messages.filter(m => m.event === 'state');
      return { result, emitted: states.length > before, state: states.at(-1).payload,
        top: document.querySelector('.section-focus-start').getBoundingClientRect().top - document.querySelector('.app-scroll-container').getBoundingClientRect().top };
    });
    assert.ok(Math.abs(currentFocus.top) < 1, `Current section top: ${currentFocus.top}`);
    assert.equal(currentFocus.result, true);
    assert.equal(currentFocus.emitted, true);
    assert.equal(currentFocus.state.focusedSectionId, emptyAncestor.focusedSectionId);
    assert.equal(currentFocus.state.focusedSectionPath.at(-1).title, 'Child');
    assert.ok(currentFocus.state.focusedSectionPath.every(c => typeof c.id === 'string'));
    // Flush immediately after a selection change: the view debounce must not
    // lose the caret when native suspends JS or switches notes.
    const persisted = await page.evaluate(async () => {
      window.memnoterEditor.exec('focusSection', { id: window.messages.filter(m => m.event === 'outline').at(-1).payload.headings.find(h => h.text === 'Child').id });
      await window.memnoterEditor.flush();
      return window.messages.filter(m => m.event === 'viewState').at(-1)?.payload;
    });
    assert.equal(Object.hasOwn(persisted, "skipCardsCreatedToday"), false);
    assert.ok(persisted?.viewByModule.one.focusedSection > 0);
    assert.ok(persisted.viewByModule.one.anchor > 0);
    // Native restores focus from preferences before opening content. Old saved
    // scroll offsets must not defeat heading alignment or the caret reveal.
    const updates = await page.evaluate(() => window.messages.filter(m => m.kind === 'call' && m.command === 'add_update' && m.args.moduleId === 'one').map((m, i) => ({ id: i + 1, bytes: m.args.bytes })));
    const restored = await context.newPage();
    await restored.addInitScript(({ persisted, updates }) => {
      window.__memnoterViewState = persisted;
      persisted.viewByModule.one.scrollTop = 500;
      delete persisted.viewByModule.one.scrollAnchor;
      const original = window.webkit.messageHandlers.memnoter.postMessage;
      window.webkit.messageHandlers.memnoter.postMessage = message => {
        if (message.kind === 'call' && message.command === 'get_content') {
          window.messages.push(message);
          queueMicrotask(() => window.__memnoterBridge.resolve(message.id, { state: [], updates, files: [] }));
        } else original(message);
      };
    }, { persisted, updates });
    await restored.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await restored.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
    await restored.evaluate(() => window.memnoterEditor.open('one'));
    await restored.waitForFunction(() => {
      const heading = document.querySelector('.section-focus-start');
      const container = document.querySelector('.app-scroll-container');
      return heading && Math.abs(heading.getBoundingClientRect().top - container.getBoundingClientRect().top) < 1;
    });
    await restored.close();
    await page.bringToFront();
    const exec = (command, args) => page.evaluate(([command, args]) => window.memnoterEditor.exec(command, args), [command, args]);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => { window.memnoterEditor.setTopInset(0); window.memnoterEditor.setBottomInset(0); });
    const result = await page.evaluate(async () => {
      await window.memnoterEditor.open('two');
      return {
        state: window.messages.filter(message => message.event === 'state').at(-1).payload,
        calls: window.messages.filter(message => message.kind === 'call').map(message => message.command),
        unknown: window.memnoterEditor.exec('unknown'),
      };
    });
    assert.equal(result.state.moduleId, 'two');
    assert.ok(result.calls.includes('add_update'));
    assert.equal(result.calls.some(command => command.startsWith('plugin:') || command === 'set_editor_history'), false);
    assert.equal(result.unknown, false);
    // Exercise the public WK bridge against the real shared schema/commands.
    const state = () => page.evaluate(() => window.messages.filter(m => m.event === 'state').at(-1).payload);
    // A hardware keyboard can leave a collapsed caret with no keyboard frame.
    // The native formatting row needs a signal on focus and on dismissal.
    await page.locator('.tiptap').click();
    await page.waitForFunction(() => window.messages.findLast(m => m.event === 'state').payload.hasFocus === true);
    assert.equal((await state()).hasSelection, false);
    await page.locator('.tiptap').evaluate(element => element.blur());
    await page.waitForFunction(() => window.messages.findLast(m => m.event === 'state').payload.hasFocus === false);
    await page.evaluate(() => window.memnoterEditor.focus());
    await page.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
    for (let level = 1; level <= 6; level++) {
      assert.equal(await exec('heading', { level }), true);
      await page.keyboard.type(`Level ${level}`);
      await page.waitForFunction(level =>
        window.messages.findLast(m => m.event === 'state').payload.headingLevel === level, level);
      assert.equal((await state()).headingLevel, level);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.messages.findLast(m => m.event === 'state').payload.blockType === 'paragraph');
    }
    await exec('paragraph');
    assert.equal(await exec('codeBlock'), true);
    await page.keyboard.type('const answer = 42;');
    assert.equal(await page.locator('.tiptap pre').textContent(), 'const answer = 42;');
    assert.equal((await state()).canIndent, false);
    await exec('codeBlock');
    await page.keyboard.press('Enter');
    await exec('bulletList');
    await page.keyboard.type('Parent');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Child');
    assert.equal((await state()).canIndent, true);
    assert.equal(await exec('indent'), true);
    assert.equal(await page.locator('.tiptap li li').textContent(), 'Child');
    assert.equal((await state()).canOutdent, true);
    assert.equal(await exec('outdent'), true);
    assert.equal(await page.locator('.tiptap li li').count(), 0);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await exec('heading', { level: 1 });
    await page.keyboard.type('Cards');
    await page.keyboard.press('Enter');
    await exec('insertSection', { kind: 'subsection' });
    await page.keyboard.type('Child section');
    assert.equal((await state()).headingLevel, 2);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Answer');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForFunction(() => {
      const { doc, selection } = document.querySelector('.tiptap').editor.state;
      return doc.textBetween(selection.from, selection.to) === 'Answer' &&
        window.messages.findLast(m => m.event === 'state').payload.canMakeCard;
    });
    assert.equal((await state()).canMakeCard, true);
    assert.equal(await exec('makeCard'), true);
    assert.equal((await state()).inCloze, true);
    assert.ok((await page.locator('.tiptap').textContent()).includes('{{Answer}}'));
    assert.equal(await exec('removeCard'), true);
    assert.equal((await state()).inCloze, false);
    await page.keyboard.type('{{one}} {{two}}');
    await page.locator('.tiptap p[data-card-kind="cloze"]').evaluate(node => {
      const answers = node.querySelectorAll('.cloze-text');
      const range = document.createRange();
      range.setStart(answers[0].firstChild, 0);
      range.setEnd(answers[1].firstChild, answers[1].textContent.length);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await page.waitForFunction(() => window.messages.filter(m => m.event === 'state').at(-1).payload.canJoinClozes);
    assert.equal((await state()).canJoinClozes, true);
    assert.equal(await exec('joinClozes'), true);
    assert.equal((await state()).canJoinClozes, false);
    assert.equal(await exec('foldCurrentSection'), true);
    assert.equal((await state()).folded, true);
    assert.equal(await exec('unfoldCurrentSection'), true);
    assert.equal((await state()).folded, false);
    assert.equal(await page.locator('.toc').count(), 0, 'native host has no hover rail');
    const focusedBeforeContents = (await state()).focusedSectionId;
    const headings = await page.evaluate(() => window.messages.filter(m => m.event === 'outline').at(-1).payload.headings);
    assert.ok(headings.length > 0);
    await exec('scrollToHeading', { id: headings.find(h => h.level === 2).id });
    assert.equal((await state()).focusedSectionId, focusedBeforeContents);
    await exec('insertSection', { kind: 'sibling' });
    await page.keyboard.type('Sibling section');
    assert.equal((await state()).headingLevel, 2);
    assert.equal(await page.locator('.tiptap').evaluate(node => node === document.activeElement), true);
    // The native bridge must pass parent through and split at the caret.
    await page.keyboard.press('Enter');
    await exec('insertSection', { kind: 'subsection' });
    await page.keyboard.type('Third level');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Following text');
    await page.evaluate(() => {
      const editor = document.querySelector('.tiptap').editor;
      editor.commands.setTextSelection(editor.state.selection.$from.start());
    });
    assert.equal(await exec('insertSection', { kind: 'parent' }), true);
    assert.equal((await state()).headingLevel, 2);
    await page.keyboard.type('Parent section');
    const parent = page.locator('.tiptap h2').filter({ hasText: 'Parent section' });
    assert.equal(await parent.count(), 1);
    assert.equal(await parent.evaluate(node => node.nextElementSibling.textContent), 'Following text');
    assert.equal(await page.locator('.tiptap').evaluate(node => node === document.activeElement), true);
    // Image selection is an editing action, but must not request text input.
    // Use the public host command and NodeView click, then return to a caret.
    await exec('showDocument');
    assert.equal(await exec('insertImage', { fileId: 'keyboard-regression' }), true);
    await page.locator('.note-image-host').dispatchEvent('click');
    assert.equal(await page.locator('.tiptap').getAttribute('inputmode'), 'none');
    assert.equal((await state()).suppressKeyboard, true);
    await page.getByRole('button', { name: 'Image actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Alt text and title', exact: true }).click();
    await page.getByPlaceholder('Describe the image').click();
    assert.equal(await page.getByPlaceholder('Describe the image').evaluate(node => node === document.activeElement), true);
    assert.equal(await page.getByPlaceholder('Describe the image').getAttribute('inputmode'), null);
    await page.locator('.tiptap h2').filter({ hasText: 'Sibling section' }).click();
    await page.waitForFunction(() => document.querySelector('.tiptap').getAttribute('inputmode') === null);
    assert.equal(await page.locator('.tiptap').getAttribute('inputmode'), null);
    assert.equal((await state()).suppressKeyboard, false);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
  }
});

test('the native card dot offers no context picker', async () => {
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => {
      window.installTestBridge({ native(message) {
        if (message.kind !== 'call') return;
        const { id, command, args } = message;
        let result = [];
        if (command === 'modules') result = [{ id: 'cloze', name: 'Cloze' }];
        if (command === 'get_content') result = { state: [], updates: [], files: [] };
        if (command === 'add_update') result = { id: 1, bytes: args.bytes };
        queueMicrotask(() => window.__memnoterBridge.resolve(id, result));
      } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.memnoterEditor);
    const offered = await page.evaluate(async () => {
      await window.memnoterEditor.open('cloze');
      const { flushCardSyncs } = await import('/src/lib/card-sync.ts');
      const { editFromCardDot } = await import('/src/lib/card-dot-actions.ts');
      const editor = document.querySelector('.tiptap').editor;
      editor.commands.setContent('<p data-card-id="cloze-card">Capital is {{Paris}}.</p>');
      await flushCardSyncs();
      editor.commands.setCardSchedules([{ id: 'cloze-card:c1', state: 0, dueAt: 0, createdAt: 0, lastReviewAt: null }], Date.now(), editFromCardDot);
      editor.commands.setTextSelection(16);
      return editor.can().editClozeContext();
    });
    await page.locator('.card-info').tap();
    await page.locator('.card-info-popup').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Edit context' }).count(), 0);
    assert.equal(offered, false);
  } finally {
    await browser?.close();
  }
});

test('the native card flag palette fits above the bottom inset without moving the note', async () => {
  let browser;
  try {
    browser = await webkit.launch();
    for (const viewport of [{ width: 390, height: 844 }, { width: 1024, height: 768 }]) {
      const page = await browser.newPage({ hasTouch: true, viewport });
      try {
        await page.addInitScript(() => {
          window.cardEdits = [];
          window.installTestBridge({ native(message) {
            if (message.kind !== 'call') return;
            const { id, command, args } = message;
            let result = [];
            if (command === 'modules') result = [{ id: 'flags', name: 'Card flags' }];
            if (command === 'get_content') result = { state: [], updates: [], files: [] };
            if (command === 'add_update') result = { id: 1, bytes: args.bytes };
            if (command === 'card_schedules') result = [{ id: 'palette-card', state: 0, dueAt: 0, createdAt: 0, lastReviewAt: null }];
            if (command === 'set_card_state') window.cardEdits.push(args);
            queueMicrotask(() => window.__memnoterBridge.resolve(id, result));
          } });
        });
        await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await page.waitForFunction(() => window.memnoterEditor);
        await page.evaluate(async () => {
          await window.memnoterEditor.open('flags');
          const { flushCardSyncs } = await import('/src/lib/card-sync.ts');
          const { editFromCardDot } = await import('/src/lib/card-dot-actions.ts');
          const editor = document.querySelector('.tiptap').editor;
          editor.commands.setContent('<p>Filler</p>'.repeat(12) + '<p data-card-id="palette-card">Capital of France :: Paris</p>');
          await flushCardSyncs();
          editor.commands.setCardSchedules([{ id: 'palette-card', state: 0, dueAt: 0, createdAt: 0, lastReviewAt: null }], Date.now(), editFromCardDot);
        });
        const dot = page.locator('.card-info');
        const popup = page.locator('.card-info-popup');
        await dot.tap();
        const closedHeight = await popup.evaluate(node => node.getBoundingClientRect().height);
        await dot.tap();
        await dot.evaluate((node, height) => {
          const bottom = Math.ceil(node.getBoundingClientRect().bottom + height + 18);
          window.memnoterEditor.setBottomInset(window.innerHeight - bottom);
        }, closedHeight);
        const geometry = () => page.evaluate(() => ({
          dot: document.querySelector('.card-info').getBoundingClientRect().toJSON(),
          text: document.querySelector('.card-block').getBoundingClientRect().toJSON(),
          scroll: document.querySelector('.app-scroll-container').scrollTop,
        }));
        const original = await geometry();
        await dot.tap();
        assert.ok(await popup.evaluate(node => node.getBoundingClientRect().top > node.parentElement.getBoundingClientRect().bottom));
        const flag = page.getByRole('button', { name: 'Flag', exact: true });
        await flag.tap();
        const fits = () => page.waitForFunction(() => {
          const container = document.querySelector('.app-scroll-container');
          const bottom = container.getBoundingClientRect().bottom - Number(container.dataset.bottomInset);
          const popup = document.querySelector('.card-info-popup')?.getBoundingClientRect();
          return popup?.height > 0 && popup.bottom <= bottom - 8;
        }, undefined, { timeout: 2000 });
        await fits();
        assert.deepEqual(await geometry(), original);
        await flag.tap();
        await fits();
        await flag.tap();
        await fits();
        await page.getByRole('button', { name: 'Purple flag', exact: true }).tap();
        assert.deepEqual(await page.evaluate(() => window.cardEdits.map(args => args.edits)), [[{ field: 'flag', value: 7 }]]);
      } finally { await page.close(); }
    }
  } finally {
    await browser?.close();
  }
});

test('native group card commands publish menu eligibility, preserve content and restore the text responder', { timeout: 60000 }, async () => {
  let browser;
  try {
    browser = await webkit.launch();
    const context = await browser.newContext({ hasTouch: true, reducedMotion: 'reduce' });
    await context.addInitScript(() => {
      window.messages = [];
      window.installTestBridge({ native: message => {
        window.messages.push(message);
        if (message.kind !== 'call') return;
        const result = message.command === 'modules' ? [{ id: 'cards', name: 'Cards' }]
          : message.command === 'get_content' ? { state: [], updates: [], files: [] }
          : message.command === 'add_update' ? { id: window.messages.length, bytes: message.args.bytes }
          : ['sync_cards', 'card_schedules', 'unindexed_card_modules', 'unindexed_modules', 'list_documents'].includes(message.command) ? [] : null;
        queueMicrotask(() => window.__memnoterBridge.resolve(message.id, result));
      } });
    });
    for (const viewport of [{ width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      const page = await context.newPage(); await page.setViewportSize(viewport);
      try {
        await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
        await page.waitForFunction(() => window.messages.some(m => m.event === 'ready'));
        await page.evaluate(() => window.memnoterEditor.open('cards'));
        const snapshot = () => page.evaluate(async () => {
          const e = document.querySelector('.tiptap').editor;
          const { extractCards } = await import('/src/lib/cards.ts');
          return { state: window.messages.filter(m => m.event === 'state').at(-1).payload,
            text: e.state.doc.textContent, cards: extractCards(e.state.doc), focused: e.view.hasFocus(), head: e.state.selection.head };
        });
        // The native menu's session.exec(..., focusAfter:true) uses this public sequence.
        const exec = command => page.evaluate(command => {
          const result = window.memnoterEditor.exec(command); window.memnoterEditor.focus(); return result;
        }, command);
        for (const kind of ['List', 'Block']) {
          await page.evaluate(() => {
            const e = document.querySelector('.tiptap').editor;
            e.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
            e.commands.setTextSelection(1); e.view.dom.blur();
          });
          assert.equal((await snapshot()).state[`canInsert${kind}Card`], true);
          assert.equal(await exec(`insert${kind}Card`), true);
          await page.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
          let current = await snapshot();
          assert.equal(current.head, 1, 'empty templates put the caret before the opener');
          assert.equal(current.text, ` ::${kind.toLowerCase()}::end`);
          assert.deepEqual(current.cards, []);
          await page.evaluate(kind => {
            const e = document.querySelector('.tiptap').editor;
            const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
            const answer = kind === 'List' ? { type: 'bulletList', content: ['First','Second'].map(text => ({ type: 'listItem', content: [p(text)] })) } : p('Answer');
            e.commands.setContent({ type: 'doc', content: [p('Question'), answer, p('After')] });
            const end = e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize;
            e.commands.setTextSelection({ from: 1, to: end - (kind === 'List' ? 3 : 1) }); e.view.dom.blur();
          }, kind);
          assert.equal((await snapshot()).state[`canMake${kind}Card`], true);
          assert.equal(await exec(`make${kind}Card`), true);
          await page.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
          current = await snapshot(); const identity = current.cards[0].id;
          assert.equal(current.cards.length, 1);
          assert.equal(current.cards[0].kind, kind === 'List' ? 'list' : 'basic');
          assert.equal(current.state[`in${kind}Card`], true);
          assert.equal(current.state.canInsertListCard, false);
          assert.ok(current.text.endsWith('::endAfter'));
          assert.equal(await exec(`remove${kind}Card`), true);
          current = await snapshot();
          assert.equal(current.text, kind === 'List' ? 'QuestionFirstSecondAfter' : 'QuestionAnswerAfter');
          assert.deepEqual(current.cards, []);
          assert.equal(await exec('undo'), true);
          assert.equal((await snapshot()).cards[0].id, identity);
        }
        // Writing a card: Enter after the question goes to its answer, and the marker stays.
        for (const [kind, keys] of [['Block', ['Answer']], ['List', ['First', 'Enter', 'Second', 'Enter', 'Enter', 'After']]]) {
          await page.evaluate(() => {
            const e = document.querySelector('.tiptap').editor;
            e.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
            e.commands.setTextSelection(1);
          });
          assert.equal(await exec(`insert${kind}Card`), true);
          await page.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
          await page.keyboard.type('Question');
          await page.keyboard.press('Enter');
          for (const key of keys) {
            if (key === 'Enter') await page.keyboard.press(key);
            else await page.keyboard.type(key);
          }
          const written = await snapshot();
          assert.equal(written.cards.length, 1, `${kind} card survives writing its answer: ${written.text}`);
          assert.equal(written.cards[0].kind, kind === 'List' ? 'list' : 'basic');
          assert.equal(written.text, kind === 'List' ? 'Question ::listFirstSecond::endAfter' : 'Question ::blockAnswer::end');
          assert.equal(written.focused, true);
        }
        await page.evaluate(() => {
          const e = document.querySelector('.tiptap').editor;
          e.setEditable(false); e.view.dispatch(e.state.tr);
        });
        const locked = (await snapshot()).state;
        for (const field of ['canInsertListCard','canInsertBlockCard','canMakeListCard','canMakeBlockCard','inListCard','inBlockCard']) assert.equal(locked[field], false);
        assert.equal(await page.evaluate(() => window.memnoterEditor.exec('insertListCard')), false);
      } finally { await page.close(); }
    }
  } finally { await browser?.close(); }
});

test('native Files opens a module Word document and a standalone presentation in the editors', async () => {
  const { readFileSync } = await import('node:fs');
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" });
    const files = ['docx', 'pptx'].map(kind => {
      const bytes = readFileSync(new URL('../src/assets/blank.' + kind, import.meta.url));
      return { id: kind, kind, moduleId: kind === 'docx' ? 'math' : '', moduleName: kind === 'docx' ? 'Math' : '',
        name: 'Example.' + kind, size: bytes.length, available: true, createdAt: 1, pageCount: null,
        contentId: kind, base64: bytes.toString('base64') };
    });
    await page.addInitScript(files => {
      window.installTestBridge({ native(message) {
        if (message.kind !== 'call') return;
        const { command, args, id } = message;
        let result = null;
        if (command === 'modules') result = [{ id: 'math', name: 'Math' }];
        if (command === 'get_content') result = { state: [], updates: [], files: [] };
        if (command === 'list_documents') result = files.filter(file => !args?.moduleId || file.moduleId === args.moduleId);
        if (command === 'read_document_content') result = files.find(file => file.id === args.id);
        if (['unindexed_modules', 'unindexed_card_modules', 'card_schedules', 'sync_cards'].includes(command)) result = [];
        queueMicrotask(() => window.__memnoterBridge.resolve(id, result));
      } });
    }, files);
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.memnoterEditor);
    await page.evaluate(async () => {
      document.documentElement.classList.add('native-phone');
      const api = window.memnoterEditor;
      await api.open('math');
      await api.openDocument('docx');
    });
    await page.locator('.word-editor .layout-page').first().waitFor();
    const row = page.getByRole('toolbar', { name: 'Document formatting' });
    // The document's controls have their own row above the formatting tools.
    const editing = page.getByRole('button', { name: 'Editing', exact: true });
    const table = row.getByRole('button', { name: 'Table', exact: true });
    const bold = row.getByRole('button', { name: 'Bold', exact: true });
    await editing.waitFor();
    const paragraph = page.locator('.word-editor .layout-page .layout-paragraph').first();
    await paragraph.tap({ position: { x: 10, y: 8 } });
    const dismiss = page.getByRole('button', { name: 'Hide keyboard' });
    await dismiss.waitFor({ timeout: 5000 });
    const controls = await editing.boundingBox();
    assert.ok(controls.y + controls.height <= (await bold.boundingBox()).y, 'formatting sits below the document controls');
    await table.scrollIntoViewIfNeeded();
    assert.ok(await row.evaluate(element => element.scrollLeft > 0), 'formatting scrolls into reach on the phone');
    await dismiss.tap();
    await dismiss.waitFor({ state: 'hidden', timeout: 3000 });
    assert.equal(await page.evaluate(() => document.activeElement.isContentEditable), false);
    await editing.tap();
    await page.getByRole('menuitem', { name: 'Viewing' }).waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1376, height: 1032 });
    await page.locator('.native-editor-workspace[data-wide="true"] .native-pdf-cover .word-editor').waitFor();
    await page.evaluate(() => window.memnoterEditor.openDocument('pptx'));
    await page.locator('.presentation-body:not([inert]) .presentation-canvas').waitFor();
    await assert.rejects(page.evaluate(() => window.memnoterEditor.openDocument('missing')), /Document not found/);
  } finally {
    await browser?.close();
  }
});

test('iPad divider resizes a PDF beside a note and remembers the split through rotation and reopening', async () => {
  const { chromium } = await import('playwright');
  const { pdfBytes } = await import('./browser/pdf-region-selection-pdf.mjs');
  for (const engine of [webkit, chromium]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, hasTouch: true, userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' });
      page.setDefaultTimeout(10000);
      await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (chunk => {
        window.installTestBridge({ native(message) {
          if (message.kind !== 'call') return;
          const { command, id } = message;
          let result = [];
          if (command === 'modules') result = [{ id: 'math', name: 'Math' }];
          if (command === 'get_content') result = { state: [], updates: [], files: [] };
          if (command === 'list_documents') result = [{ id: 'book', moduleId: 'math', kind: 'pdf', name: 'Book.pdf', available: true, pageCount: 1 }];
          if (command === 'read_pdf_chunk') result = chunk;
          if (command === 'load_annotations') result = { state: null, revision: 0, generation: 'resize' };
          queueMicrotask(() => window.__memnoterBridge.resolve(id, result));
        } });
      })(${JSON.stringify({ total: pdfBytes(1).length, data: pdfBytes(1).toString('base64'), offset: 0 })});`);
      await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
      const open = async () => {
        await page.waitForFunction(() => window.memnoterEditor);
        await page.evaluate(() => window.memnoterEditor.open('math'));
        await page.locator('[data-pdf-note="math"]').waitFor();
        await page.evaluate(() => window.memnoterEditor.pdfCommand('openFile', 'book'));
        await page.locator('.native-pdf-beside .pdf-page canvas').first().waitFor();
      };
      await open();
      const divider = page.getByRole('separator', { name: 'Resize files panel' });
      const pane = page.locator('.native-pdf-beside');
      const start = (await pane.boundingBox()).width;
      const grip = await divider.boundingBox();
      const x = grip.x + 14, y = grip.y + grip.height / 2;
      if (engine === chromium) {
        const touch = await page.context().newCDPSession(page);
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x,y}] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{x:x-220,y}] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.mouse.move(x,y); await page.mouse.down();
        await page.mouse.move(x-220,y,{steps:8}); await page.mouse.up();
      }
      await page.waitForFunction(width => document.querySelector('.native-pdf-beside').clientWidth >= width - 1, start + 220);
      const expanded = (await pane.boundingBox()).width;
      await page.waitForFunction(width => {
        const sheet = document.querySelector('.native-pdf-beside .pdf-page').getBoundingClientRect();
        return Math.abs(sheet.width - width) < 1 && Math.abs(sheet.right - window.innerWidth) < 1;
      }, expanded);
      assert.ok(Math.abs(expanded - start - 220) <= 1);
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForFunction(() => document.querySelector('.native-pdf-beside')?.clientWidth === 460);
      await page.setViewportSize({ width: 620, height: 820 });
      await page.locator('.native-pdf-cover').waitFor();
      assert.equal(await divider.count(), 0);
      await page.setViewportSize({ width: 1180, height: 820 });
      await pane.waitFor();
      assert.equal((await pane.boundingBox()).width, expanded);
      // The sheet keeps its full-screen width until it refits, and zooming would start from that.
      await page.waitForFunction(width => Math.abs(document.querySelector('.native-pdf-beside .pdf-page').getBoundingClientRect().width - width) < 1, expanded);
      await page.evaluate(() => window.memnoterEditor.pdfCommand('zoomIn'));
      await page.waitForFunction(width => document.querySelector('.pdf-page').clientWidth > width, expanded);
      const manual = (await page.locator('.pdf-page').first().boundingBox()).width;
      await page.reload(); await open();
      await page.setViewportSize({ width: 1000, height: 800 });
      await page.waitForFunction(width => document.querySelector('.native-pdf-beside').clientWidth < width, expanded);
      assert.equal((await page.locator('.pdf-page').first().boundingBox()).width, manual);
      await page.setViewportSize({ width: 1180, height: 820 });
      await page.waitForFunction(width => document.querySelector('.native-pdf-beside').clientWidth === width, expanded);
      assert.equal((await pane.boundingBox()).width, expanded);
    } finally { await browser.close(); }
  }
});

test('iPad note links open without focusing the editor and regular text still edits', async () => {
  const note = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  text.insert(0, 'Read article', { link: { href: 'https://example.org/article' } });
  const reference = new Y.XmlElement('mention');
  reference.setAttribute('target', { kind: 'module', id: 'two', nodeId: null, locator: null });
  reference.setAttribute('mentionId', 'ref1');
  paragraph.insert(0, [text, reference]);
  const next = new Y.XmlElement('paragraph');
  const plain = new Y.XmlText();
  plain.insert(0, 'Edit here');
  next.insert(0, [plain]);
  note.getXmlFragment('default').insert(0, [paragraph, next]);
  const state = Array.from(Y.encodeStateAsUpdate(note));
  note.destroy();
  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ hasTouch: true, userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' });
    page.setDefaultTimeout(6000);
    await page.addInitScript(`window.messages = []; (${installTestBridge.toString()})({ native(message) {
      window.messages.push(message);
      if (message.kind !== 'call') return;
      const result = message.command === 'get_content' ? { state: ${JSON.stringify(state)}, updates: [], files: [] } :
        message.command === 'modules' ? [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] : [];
      queueMicrotask(() => window.__memnoterBridge.resolve(message.id, result));
    } });`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.memnoterEditor);
    await page.evaluate(() => window.memnoterEditor.open('one'));
    await page.locator('.tiptap a').evaluate(el => {
      window.focusCount = 0;
      el.closest('.tiptap').addEventListener('focus', () => window.focusCount++);
    });
    await page.locator('.tiptap a').tap();
    await page.waitForFunction(() => window.messages.some(m => m.command === 'open_external_link' && m.args.href === 'https://example.org/article'));
    await page.locator('.tiptap [data-mention]').tap();
    await page.waitForFunction(() => window.messages.some(m => m.event === 'openModule'));
    assert.equal(await page.evaluate(() => window.focusCount), 0);
    await page.getByText('Edit here').tap();
    await page.waitForFunction(() => document.activeElement.matches('.tiptap'));
  } finally { await browser?.close(); }
});

test('iPad inserts a section mention above the keyboard and sends its exact destination on tap', async () => {
  const note = new Y.Doc();
  const heading = new Y.XmlElement('heading');
  heading.setAttribute('level', 1);
  heading.setAttribute('data-toc-id', 'eigenvectors');
  const title = new Y.XmlText();
  title.insert(0, 'Eigenvectors');
  heading.insert(0, [title]);
  const intro = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  text.insert(0, 'Introduction');
  intro.insert(0, [text]);
  note.getXmlFragment('default').insert(0, [intro, heading]);
  const state = Array.from(Y.encodeStateAsUpdate(note));
  note.destroy();
  const source = new Y.Doc();
  const paragraphs = Array.from({ length: 17 }, (_, index) => {
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, `Paragraph ${index + 1}`);
    paragraph.insert(0, [text]);
    return paragraph;
  });
  source.getXmlFragment('default').insert(0, [...paragraphs, new Y.XmlElement('paragraph')]);
  const sourceState = Array.from(Y.encodeStateAsUpdate(source));
  source.destroy();

  let browser;
  try {
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 820, height: 900 }, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' });
    page.setDefaultTimeout(6000);
    await page.addInitScript(({ state, sourceState }) => {
      window.messages = [];
      window.installTestBridge({ native(message) {
        window.messages.push(message);
        if (message.kind !== 'call') return;
        const { command, args } = message;
        let result = [];
        if (command === 'get_content') result = { state: args.moduleId === 'two' ? state : sourceState, updates: [], files: [] };
        if (command === 'modules') result = [{ id: 'one', name: 'Scratch' }, { id: 'two', name: 'Linear Algebra' }];
        if (command === 'list_documents') result = [{ id: 'guide', name: 'Study guide.pdf', moduleId: 'two', moduleName: 'Linear Algebra',
          kind: 'pdf', available: false, size: 0, pageCount: 2, createdAt: 0, contentId: 'guide-content' }];
        if (command === 'question_bank_enabled') result = true;
        if (command === 'question_bank_index' && args.moduleId === 'two') result = {
          questions: [{ id: 'proof', title: 'Prove the theorem', order: 0 }],
          worksheets: [{ id: 'practice', title: 'Practice worksheet' }],
        };
        if (command === 'add_update') result = { id: window.messages.length, bytes: args.bytes };
        queueMicrotask(() => window.__memnoterBridge.resolve(message.id, result));
      } });
    }, { state, sourceState });
    await page.goto(`http://localhost:${server.httpServer.address().port}/editor.html`);
    await page.waitForFunction(() => window.memnoterEditor);
    await page.evaluate(async () => {
      await window.memnoterEditor.open('one');
      window.memnoterEditor.setTopInset(60);
    });
    await page.locator('.tiptap p').last().tap();
    await waitForEditorSelection(page);
    await page.keyboard.type('@');
    await page.getByRole('option', { name: 'Linear Algebra', exact: true }).waitFor();
    await page.getByRole('option', { name: 'Study guide', exact: true }).waitFor();
    await page.getByRole('option', { name: /Prove the theorem/ }).waitFor();
    await page.getByRole('option', { name: /Practice worksheet/ }).waitFor();
    const menu = page.getByRole('listbox');
    const keyboardTop = await page.evaluate(() => {
      const { view, state } = document.querySelector('.tiptap').editor;
      return Math.ceil(view.coordsAtPos(state.selection.head).bottom + 36);
    });
    const bottomBeforeKeyboard = await menu.evaluate(list => list.getBoundingClientRect().bottom);
    assert.ok(bottomBeforeKeyboard > keyboardTop, `The inset at ${keyboardTop}px must overlap the original menu at ${bottomBeforeKeyboard}px`);
    await page.evaluate(top => window.memnoterEditor.setBottomInset(window.innerHeight - top), keyboardTop);
    await page.waitForFunction(top => {
      const list = document.querySelector('[role="listbox"]');
      return list?.getBoundingClientRect().bottom <= top;
    }, keyboardTop);
    await page.keyboard.type('eigen');
    const option = page.getByRole('option', { name: 'Eigenvectors Linear Algebra' });
    await option.waitFor();
    assert.ok(await menu.evaluate((list, top) => list.getBoundingClientRect().bottom <= top, keyboardTop));
    await option.tap();

    const link = page.locator('.tiptap [data-mention]');
    await link.waitFor();
    assert.match(await link.textContent(), /Eigenvectors/);
    assert.deepEqual(JSON.parse(await link.getAttribute('data-target')),
      { kind: 'heading', id: 'two', nodeId: 'eigenvectors', locator: null });
    await waitForEditorSelection(page);
    await page.waitForFunction(top => {
      const { view, state } = document.querySelector('.tiptap').editor;
      return view.coordsAtPos(state.selection.head).bottom <= top;
    }, keyboardTop);

    await link.tap();
    await page.waitForFunction(() => window.messages.some(message => message.event === 'openModule'));
    assert.deepEqual(await page.evaluate(() => window.messages.filter(message => message.event === 'openModule').map(message => message.payload)),
      [{ moduleId: 'two', reference: { kind: 'heading', nodeId: 'eigenvectors' } }]);

    assert.equal(await page.evaluate(async () => {
      const { moduleId, reference } = window.messages.find(message => message.event === 'openModule').payload;
      await window.memnoterEditor.open(moduleId);
      return window.memnoterEditor.navigateMention(moduleId, reference);
    }), true);
    await page.waitForFunction(() => Math.abs(document.querySelector('.tiptap h1').getBoundingClientRect().top -
      document.querySelector('.app-scroll-container').getBoundingClientRect().top - 60) < 2);

    await page.evaluate(() => window.memnoterEditor.open('one'));
    await page.locator('.tiptap p').last().tap();
    await waitForEditorSelection(page);
    await page.evaluate(() => {
      const editor = document.querySelector('.tiptap').editor;
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    });
    await waitForEditorSelection(page);
    await page.keyboard.type('@study');
    await page.getByRole('option', { name: 'Study guide', exact: true }).tap();
    await page.locator('.tiptap [data-mention]').filter({ hasText: 'Study guide' }).tap();
    await page.waitForFunction(() => {
      const reader = window.messages.findLast(message => message.event === 'pdfReader')?.payload;
      return reader?.activeId === 'guide' && reader.moduleId === 'one' && reader.fullscreen;
    });
    // The iPad's Exit full screen button sends openBeside.
    await page.evaluate(() => window.memnoterEditor.pdfCommand('openBeside'));
    await page.getByRole('complementary', { name: 'Files' }).waitFor({ state: 'hidden' });
  } finally { await browser?.close(); }
});
