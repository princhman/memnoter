import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

async function docx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Original paragraph</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({ type: 'base64' });
}
test('Word edits persist and stale saves retain a conflicted copy', async () => {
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
        if (command === 'publish_document' && args.id === 'copy') return { ...state.copies[0] };
        if (command === 'publish_document') { state.publishes++; state.record.contentId = `publish-${state.publishes}`; persist(); return { ...state.record }; }
        if (command === 'resolve_document_conflict') { const copy = { ...record, id: 'copy', name: 'Example (conflicted copy).docx', bytes: Array.from(Uint8Array.from(atob(args.bytesBase64), char => char.charCodeAt(0))) }; state.copies.push(copy); persist(); return copy; }
        if (command === 'add_document_bytes') { const copy = { ...record, id: 'copy', name: args.name, bytes: args.bytes }; state.copies.push(copy); persist(); return copy; }
        return [];
      } } });
    }, { base64: await docx() });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    await page.getByRole('toolbar', { name: 'Document formatting' }).waitFor();
    const line = page.locator('.word-editor .layout-page').getByText('Original paragraph', { exact: true }).last(); await line.click(); await page.waitForTimeout(200); await page.keyboard.press('Control+Home'); await page.waitForTimeout(100);
    await page.keyboard.type('First ', { delay: 15 }); await page.getByRole('button', { name: 'Bold', exact: true }).click();
    await page.keyboard.type('Bold ', { delay: 15 }); await page.keyboard.press('ControlOrMeta+b'); await page.keyboard.type('Plain ', { delay: 15 });
    await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.textContent.includes('First Bold Plain Original'));
    await page.getByRole('button', { name: 'Table', exact: true }).click(); await page.getByRole('button', { name: 'Insert 2 by 2 table', exact: true }).click();
    await page.locator('.word-editor table').first().waitFor(); await page.waitForTimeout(250); await page.locator('.word-editor [contenteditable=true]').first().focus(); await page.keyboard.press('Control+End'); await page.waitForTimeout(150);
    await page.getByRole('button', { name: 'Insert', exact: true }).click(); await page.getByRole('menuitem', { name: /^Page break(?: |$)/ }).click();
    await page.locator('.word-editor .layout-page').nth(1).waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
    await page.keyboard.type('Next page', { delay: 20 });
    await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.textContent.includes('Next page'));
    await page.waitForTimeout(1800);
    const zip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true }); const xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /First /); assert.match(xml, /<w:b/); assert.match(xml, /<w:tbl/); assert.match(xml, /w:type="page"/); assert.match(xml, /Next page/);
    await page.screenshot({path:'/tmp/word-light.png'});
    await page.locator('.word-editor input[type=file]').first().setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAAA8CAIAAAB+RarbAAAAYElEQVR4nO3PAQ3AIADAMMC/DXSCi5PsrYJtnj1+Zb0O+JrhOsN1husM1xmuM1xnuM5wneE6w3WG6wzXGa4zXGe4znCd4TrDdYbrDNcZrjNcZ7jOcJ3hOsN1husM1xmuuyTpAhxPesoTAAAAAElFTkSuQmCC', 'base64') });
    const image = page.locator('.word-editor .layout-page img').first(); await image.waitFor(); await image.click();
    const handle = page.locator('.word-editor [data-handle="se"]'); await handle.waitFor();
    await handle.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
    await handle.scrollIntoViewIfNeeded(); const bounds = await handle.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down(); await page.mouse.move(bounds.x + 80, bounds.y + 60, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(2000); const imageZip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    const imageXml = await imageZip.file('word/document.xml').async('string'); assert.match(imageXml, /<w:drawing/); const extent = imageXml.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
    const paintedImage = await image.evaluate(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
    assert.ok(extent && Number(extent[1]) > 762000 && Number(extent[2]) > 571500, `pointer resize persists larger dimensions in DOCX: ${JSON.stringify({ extent, paintedImage })}`);

    await page.getByRole('button', { name: 'Image actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Alt text and title', exact: true }).click();
    await page.getByRole('dialog').getByRole('textbox', { name: 'Alt text', exact: true }).fill('Orange rectangle'); await page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click(); await page.waitForTimeout(1800);
    const propertiesZip = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true }); assert.match(await propertiesZip.file('word/document.xml').async('string'), /Orange rectangle/);
    // Resizing the picture on page two can leave the first page unmounted.
    await page.locator('.layout-page').first().scrollIntoViewIfNeeded();
    // Identical formatting can be split across several painted runs after a save.
    const paragraph = page.locator('.word-editor .layout-page').getByText(/Original paragraph$/).last();
    await paragraph.click(); await page.waitForTimeout(200); await page.keyboard.press('Control+Home'); await page.waitForTimeout(100); await page.keyboard.type('Before close ', { delay: 20 }); await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.textContent.includes('Before close'));
    await page.getByRole('button', { name: 'Files', exact: true }).first().click();
    await page.waitForFunction(() => !document.querySelector('.word-editor'));
    await page.waitForTimeout(1800);
    const closed = await JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true }); assert.match(await closed.file('word/document.xml').async('string'), /Before close/);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    // Finish reopening before starting the explicit reload.
    await paragraph.waitFor();
    await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.textContent.includes('Plain Original paragraph'));
    await page.reload(); await paragraph.click(); await page.waitForTimeout(200); await page.keyboard.press('Control+Home'); await page.waitForTimeout(100);
    await page.evaluate(() => { window.wordFixture.record.contentId = 'remote-version'; }); await page.keyboard.type('Local conflict ', { delay: 20 });
    await page.waitForFunction(() => window.wordFixture.copies.length === 1);
    const copy = await page.evaluate(() => window.wordFixture.copies[0]); assert.equal(copy.name, 'Example (conflicted copy).docx');
    const conflict = await JSZip.loadAsync(new Uint8Array(copy.bytes)); assert.match(await conflict.file('word/document.xml').async('string'), /Local conflict/);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});

test('zero-delay typing survives navigation, document switch, and pane to fullscreen', async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    for (const exit of ['navigate', 'switch', 'fullscreen']) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.setDefaultTimeout(15000);
      await page.addInitScript(({ base64 }) => {
        const records = ['one', 'two'].map(id => ({ id, moduleId: 'module', moduleName: 'Notes', name: id + '.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: id + '-base' }));
        window.exitFixture = { bytes: { one: base64, two: base64 }, saves: 0 };
        window.installTestBridge({ tauri: { invoke: async (command, args) => {
          if (command.startsWith('plugin:')) return 1;
          if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
          if (command === 'list_documents') return structuredClone(records);
          if (command === 'get_content') return { state: [0, 0], updates: [] };
          if (command === 'read_document_content') return { contentId: records.find(row => row.id === args.id).contentId, base64: window.exitFixture.bytes[args.id] };
          if (command === 'save_document_content') {
            const record = records.find(row => row.id === args.id);
            if (record.contentId !== args.expectedContentId) throw new Error('STALE_DOCUMENT_CONTENT');
            window.exitFixture.bytes[args.id] = args.bytesBase64;
            record.contentId = 'saved-' + ++window.exitFixture.saves;
            return { ...record };
          }
          if (command === 'publish_document') return { ...records.find(row => row.id === args.id) };
          return [];
        } } });
      }, { base64: await docx() });
      await page.goto(`http://localhost:${server.httpServer.address().port}/files/one`);
      if (exit === 'fullscreen') await page.getByRole('button', { name: 'Open beside note', exact: true }).click();
      const line = page.locator('.word-editor .layout-page').getByText('Original paragraph', { exact: true }).last();
      await line.click();
      // Focus state, rather than a sleep, establishes the precondition for typing.
      await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
      const marker = 'Zero delay ' + exit + ' ';
      await page.keyboard.type(marker, { delay: 0 });
      // Execute the exit directly after typing, without locator polling, frames or sleeps.
      await page.evaluate(exit => {
        const button = name => Array.from(document.querySelectorAll('button')).find(node => node.getAttribute('aria-label') === name || node.textContent.trim() === name);
        if (exit === 'navigate') button('Files').click();
        else if (exit === 'fullscreen') button('Open full screen').click();
        else {
          history.pushState(null, '', '/files/two');
          dispatchEvent(new PopStateEvent('popstate'));
        }
      }, exit);
      // A slow typing burst can autosave a prefix before the exit flush. Inspect
      // successive persisted packages, with one deadline for the complete marker.
      const deadline = Date.now() + 15_000;
      let revision = 0;
      let persisted = '';
      while (!persisted.includes(marker) && Date.now() < deadline) {
        const next = await page.waitForFunction(previous => {
          const { saves, bytes } = window.exitFixture;
          return saves > previous && { saves, base64: bytes.one };
        }, revision, { timeout: Math.max(1, deadline - Date.now()) });
        const { saves, base64 } = await next.jsonValue();
        revision = saves;
        const saved = await JSZip.loadAsync(base64, { base64: true });
        persisted = await saved.file('word/document.xml').async('string');
      }
      assert.ok(persisted.includes(marker), exit + ' saves every character');
      if (exit === 'switch') await page.waitForURL('**/files/two');
      if (exit === 'fullscreen') {
        await page.waitForURL(url => url.pathname === '/files/one');
        await page.waitForFunction(marker => Array.from(document.querySelectorAll('.word-editor [contenteditable=true]')).some(node => node.textContent.includes(marker)), marker);
      }
      await page.close();
    }
  } finally { await browser?.close(); await server.close(); }
});

for (const completion of ['navigation', 'timeout', 'failure']) test(`a worker save cannot overwrite typing captured while leaving the document (${completion})`, async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    if (completion === 'timeout') await page.clock.install();
    await page.addInitScript(({ base64, completion }) => {
      const record = { id: 'background', moduleId: 'module', moduleName: 'Notes', name: 'Background.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: 'base' };
      const persisted = JSON.parse(localStorage.getItem('background-fixture') ?? 'null');
      if (persisted) Object.assign(record, persisted.record);
      window.backgroundFixture = { base64: persisted?.base64 ?? base64, saves: persisted?.saves ?? 0, captured: false, failures: [] };
      const gate = new Promise(resolve => { window.releaseBackgroundSave = resolve; });
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args);
          this.addEventListener('error', event => window.backgroundFixture.failures.push(event.message));
        }
        set onmessage(handler) {
          super.onmessage = async event => {
            if (event.data.type === 'failed') window.backgroundFixture.failures.push(event.data.message);
            if (event.data.type === 'saved' && !window.backgroundFixture.captured) {
              window.backgroundFixture.captured = true;
              await gate;
              if (completion === 'failure') {
                handler?.call(this, { data: { type: 'failed', message: 'Injected worker failure' } });
                return;
              }
            }
            handler?.call(this, event);
          };
        }
      };
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: window.backgroundFixture.base64 };
        if (command === 'save_document_content') {
          window.backgroundFixture.base64 = args.bytesBase64;
          record.contentId = 'saved-' + ++window.backgroundFixture.saves;
          localStorage.setItem('background-fixture', JSON.stringify({ record, base64: window.backgroundFixture.base64, saves: window.backgroundFixture.saves }));
          return { ...record };
        }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    }, { base64: await docx(), completion });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/background`);
    await page.locator('.layout-page').getByText('Original paragraph', { exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
    await page.keyboard.press('Home');
    await page.keyboard.type('First snapshot ');
    await page.waitForFunction(() => window.backgroundFixture.captured || window.backgroundFixture.failures.length > 0);
    assert.deepEqual(await page.evaluate(() => window.backgroundFixture.failures), []);
    await page.keyboard.type('Newer typing ');
    if (completion === 'timeout') {
      await page.clock.fastForward(15_100);
      await page.waitForFunction(() => window.backgroundFixture.saves > 0);
    }
    await page.getByRole('button', { name: 'Files', exact: true }).first().click();
    await page.locator('.word-editor').waitFor({ state: 'detached' });
    await page.evaluate(() => window.releaseBackgroundSave());
    await page.waitForFunction(minimum => window.backgroundFixture.saves >= minimum, completion === 'failure' ? 1 : 2);
    const { base64, failures } = await page.evaluate(() => window.backgroundFixture);
    const saved = await JSZip.loadAsync(base64, { base64: true });
    const xml = await saved.file('word/document.xml').async('string');
    assert.match(xml, /First snapshot Newer typing Original paragraph/);
    assert.deepEqual(failures, []);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/background`);
    await page.locator('.layout-page').getByText('First snapshot Newer typing Original paragraph', { exact: true }).waitFor();
  } finally { await browser?.close(); await server.close(); }
});

test('live reflow after Enter and Backspace matches a full layout on reopen', async () => {
  const zip = await JSZip.loadAsync(await docx(), { base64: true });
  const paragraphs = Array.from({ length: 10 }, (_, i) => `<w:p><w:r><w:t>Flow ${i + 1}. ${'A paragraph wraps across lines while the surrounding page flow stays consistent. '.repeat(4)}</w:t></w:r></w:p>`);
  paragraphs.splice(5, 0, '<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Table beside the flow</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Second cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>');
  zip.file('word/document.xml', (await zip.file('word/document.xml').async('string')).replace('<w:p><w:r><w:t>Original paragraph</w:t></w:r></w:p>', paragraphs.join('')).replace('w:h="15840"', 'w:h="7200"').replaceAll('1440', '720'));
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.addInitScript(({ base64 }) => {
      const persisted = JSON.parse(localStorage.getItem('flow-fixture') ?? 'null');
      const record = persisted?.record ?? { id: 'flow', moduleId: 'module', moduleName: 'Notes', name: 'Flow.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: 'base' };
      window.flowFixture = { record, base64: persisted?.base64 ?? base64, saves: persisted?.saves ?? 0 };
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: window.flowFixture.base64 };
        if (command === 'save_document_content') {
          window.flowFixture.base64 = args.bytesBase64;
          record.contentId = 'saved-' + ++window.flowFixture.saves;
          localStorage.setItem('flow-fixture', JSON.stringify(window.flowFixture));
          return { ...record };
        }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    }, { base64: await zip.generateAsync({ type: 'base64' }) });
    const url = `http://localhost:${server.httpServer.address().port}/files/flow`;
    await page.goto(url);
    await page.locator('.layout-page').getByText('Flow 10.', { exact: false }).first().click({ position: { x: 20, y: 10 } });
    await page.keyboard.press('Control+End');
    const initialPageCount = await page.locator('.layout-page').count();
    await page.locator('[data-folio-scroll]').first().evaluate(root => { window.flowScrollRoot = root; });
    const caretVisible = () => page.waitForFunction(() => {
      const caret = document.querySelector('.word-editor [data-testid="caret"]')?.getBoundingClientRect();
      const viewport = window.flowScrollRoot?.getBoundingClientRect();
      return caret && viewport && caret.top >= viewport.top && caret.bottom <= viewport.bottom;
    }, null, { timeout: 2000 });
    for (let i = 0; i < 64; i++) await page.keyboard.press('Enter');
    assert.ok(await page.locator('.layout-page').count() > initialPageCount);
    await caretVisible();
    // The caret can be visible while the last Enter is still scrolling it
    // into place. Measure the wheel movement from a settled viewport.
    await page.waitForFunction(() => {
      const top = window.flowScrollRoot.scrollTop;
      window.flowStableFrames = top === window.flowLastTop ? window.flowStableFrames + 1 : 0;
      window.flowLastTop = top;
      return top > 100 && window.flowStableFrames >= 3;
    });
    const beforeScroll = await page.evaluate(() => window.flowScrollRoot.scrollTop);
    const scrollBounds = await page.evaluate(() => { const r = window.flowScrollRoot.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await page.mouse.move(scrollBounds.x, scrollBounds.y); await page.mouse.wheel(0, -200);
    await page.waitForFunction(before => window.flowScrollRoot.scrollTop < before - 100, beforeScroll);
    const afterScroll = await page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise(resolve => requestAnimationFrame(resolve));
      return window.flowScrollRoot.scrollTop;
    });
    assert.ok(afterScroll < beforeScroll - 100, 'manual scrolling does not jump back to the caret');
    for (let i = 0; i < 64; i++) await page.keyboard.press('Backspace');
    assert.equal(await page.locator('.layout-page').count(), initialPageCount);
    await caretVisible();
    await page.locator('.layout-page').getByText('Flow 3.', { exact: false }).first().click({ position: { x: 20, y: 10 } });
    await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
    await page.keyboard.press('Home');
    for (let i = 0; i < 8; i++) await page.keyboard.press('Enter');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('REFLOWMARKER');
    await page.locator('.layout-page').getByText('REFLOWMARKER', { exact: false }).first().waitFor();
    const geometry = () => page.locator('.word-editor .layout-page').evaluateAll(pages => pages.map(page => {
      const bounds = page.getBoundingClientRect();
      return { width: Math.round(bounds.width * 100), height: Math.round(bounds.height * 100), lines: [...page.querySelectorAll('.layout-line')].map(line => {
        const rect = line.getBoundingClientRect();
        return { text: line.textContent, x: Math.round((rect.x - bounds.x) * 100), y: Math.round((rect.y - bounds.y) * 100), width: Math.round(rect.width * 100), height: Math.round(rect.height * 100) };
      }) };
    }));
    await page.locator('.layout-page').getByText('Flow 8.', { exact: false }).first().click({ position: { x: 20, y: 10 } });
    await page.keyboard.press('Home'); await page.keyboard.type('LATERMARKER');
    await page.locator('.layout-page').getByText('LATERMARKERFlow 8.', { exact: false }).first().waitFor();
    const incremental = await geometry();
    assert.ok(incremental.length > 1 && incremental.length < 8, 'the fixture exercises page flow without virtual shells');
    await page.getByRole('button', { name: 'Files', exact: true }).first().click();
    // An earlier autosave can lack the last edits, so wait for the save that has them.
    const savedText = async () => (await JSZip.loadAsync(await page.evaluate(() => window.flowFixture.base64), { base64: true })).file('word/document.xml').async('string');
    for (let i = 0; i < 300 && !(await savedText()).includes('LATERMARKER'); i++) await page.waitForTimeout(100);
    assert.match(await savedText(), /LATERMARKER/, 'leaving the document saves the last edits');
    await page.goto(url);
    await page.locator('.layout-page').getByText('REFLOWMARKER', { exact: false }).first().waitFor();
    assert.deepEqual(await geometry(), incremental, 'page count, line text, breaks, and positions match a fresh full layout');
  } finally { await browser?.close(); await server.close(); }
});

test('Word lifecycle preserves drafts and composition during saves and navigation', { timeout: 240000 }, async t => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch();
    const open = async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.setDefaultTimeout(10000);
      await page.addInitScript(({ base64 }) => {
        const record = { id: 'lifecycle', moduleId: 'module', moduleName: 'Notes', name: 'Lifecycle.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: 'base' };
        window.lifecycle = { record, base64, fail: false, saves: 0, attempts: 0, hold: false };
        window.installTestBridge({ tauri: { invoke: async (command, args) => {
          if (command.startsWith('plugin:')) return 1;
          if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
          if (command === 'get_content') return { state: [0, 0], updates: [] };
          if (command === 'list_documents') return [{ ...record }];
          if (command === 'read_document_content') {
            if (window.lifecycle.readHold) await new Promise(resolve => { window.lifecycle.readRelease = resolve; });
            return { contentId: record.contentId, base64: window.lifecycle.base64 };
          }
          if (command === 'save_document_content') {
            window.lifecycle.attempts++;
            if (window.lifecycle.hold) await new Promise(resolve => { window.lifecycle.release = resolve; });
            if (window.lifecycle.fail) throw new Error('disk full');
            window.lifecycle.base64 = args.bytesBase64;
            record.contentId = 'save-' + ++window.lifecycle.saves;
            return { ...record };
          }
          if (command === 'publish_document') return { ...record };
          return [];
        } } });
      }, { base64: await docx() });
      await page.goto(`http://localhost:${server.httpServer.address().port}/files/lifecycle`);
      await page.locator('.layout-page').getByText('Original paragraph', { exact: true }).last().click();
      await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
      await page.keyboard.press('Home');
      return page;
    };
    const xml = async page => {
      const zip = await JSZip.loadAsync(await page.evaluate(() => window.lifecycle.base64), { base64: true });
      return zip.file('word/document.xml').async('string');
    };
    await t.test('a failed save is retained visibly on reopen and retry', async () => {
      const page = await open();
      try {
        await page.evaluate(() => { window.lifecycle.fail = true; });
        await page.keyboard.type('Retained draft ');
        await page.waitForFunction(() => window.lifecycle.attempts > 0);
        await page.getByRole('button', { name: 'Files', exact: true }).first().click();
        await page.locator('.word-editor').waitFor({ state: 'detached' });
        await page.evaluate(() => { history.pushState(null, '', '/files/lifecycle'); dispatchEvent(new PopStateEvent('popstate')); });
        await page.locator('.layout-page').getByText('Retained draft Original paragraph', { exact: true }).waitFor();
        await page.evaluate(async () => {
          window.lifecycle.fail = false;
          await (await import('/src/lib/word-document-session.ts')).retryWordDocumentSaves();
        });
        assert.match(await xml(page), /Retained draft Original paragraph/);
      } finally { await page.close(); }
    });
    await t.test('quit freezes input while draining and a failed quit preserves editing', async () => {
      const page = await open();
      try {
        await page.keyboard.type('Before quit ');
        await page.evaluate(async () => {
          window.lifecycle.hold = true; window.lifecycle.fail = true;
          const { exclusiveWrite } = await import('/src/lib/write-lifecycle.ts');
          window.lifecycle.quit = exclusiveWrite(async () => { window.lifecycle.exited = true; }, { kind: 'close' }).catch(error => { window.lifecycle.quitError = error.message; });
        });
        await page.waitForFunction(() => !!window.lifecycle.release);
        await page.keyboard.type('MUST NOT APPEAR');
        assert.doesNotMatch(await page.locator('.word-editor').textContent(), /MUST NOT APPEAR/);
        await page.evaluate(async () => { window.lifecycle.hold = false; window.lifecycle.release(); await window.lifecycle.quit; });
        assert.equal(await page.evaluate(() => window.lifecycle.exited), undefined);
        await page.locator('.layout-page').getByText('Before quit Original paragraph', { exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
        await page.keyboard.press('Home'); await page.keyboard.type('After failed quit ');
        await page.evaluate(async () => {
          window.lifecycle.fail = false; window.lifecycle.hold = false;
          await (await import('/src/lib/write-lifecycle.ts')).exclusiveWrite(async () => { window.lifecycle.exited = true; }, { kind: 'close' });
        });
        assert.match(await xml(page), /After failed quit Before quit Original paragraph/);
        assert.equal(await page.evaluate(() => window.lifecycle.exited), true);
      } finally { await page.close(); }
    });
    await t.test('remote replacement blocks real typing until the new bytes load', async () => {
      const page = await open();
      try {
        await page.evaluate(async () => {
          window.lifecycle.record.contentId = 'remote-next'; window.lifecycle.readHold = true;
          const { queryClient } = await import('/src/lib/query-client.ts');
          void queryClient.invalidateQueries({ queryKey: ['documents'] });
        });
        await page.waitForFunction(() => !!window.lifecycle.readRelease);
        await page.keyboard.type('MUST NOT APPEAR');
        assert.doesNotMatch(await page.locator('.word-editor').textContent(), /MUST NOT APPEAR/);
        await page.evaluate(() => { window.lifecycle.readHold = false; window.lifecycle.readRelease(); });
        await page.waitForFunction(() => !!document.querySelector('.word-editor [contenteditable=true]'));
        await page.locator('.layout-page').getByText('Original paragraph', { exact: true }).last().click();
        await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
        await page.keyboard.press('Home'); await page.keyboard.type('After remote ');
        await page.evaluate(async () => { await (await import('/src/lib/word-document-session.ts')).retryWordDocumentSaves(); });
        assert.match(await xml(page), /After remote Original paragraph/);
      } finally { await page.close(); }
    });
    if (process.env.BROWSER === 'chromium') for (const action of ['leave', 'quit', 'save']) await t.test(`active native composition survives ${action}`, async () => {
      const page = await open();
      try {
        await page.clock.install();
        await page.keyboard.type('Committed ');
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
        await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.textContent.includes('日本'));
        await page.clock.fastForward(2000);
        assert.equal(await page.evaluate(() => window.lifecycle.saves), 0, 'autosave leaves provisional composition alone');
        if (action === 'leave') await page.getByRole('button', { name: 'Files', exact: true }).first().click();
        else await page.evaluate(async action => {
          if (action === 'quit') await (await import('/src/lib/write-lifecycle.ts')).exclusiveWrite(async () => {}, { kind: 'close' });
          else await (await import('/src/lib/word-document-session.ts')).retryWordDocumentSaves();
        }, action);
        await page.waitForFunction(() => window.lifecycle.saves > 0);
        assert.match(await xml(page), /日本Original paragraph/);
      } finally { await page.close(); }
    });
  } finally { await browser?.close(); await server.close(); }
});
