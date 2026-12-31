import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserHarness } from './browser.mjs';

// Word and browser shortcuts use Command on macOS, Control elsewhere.
export const nativeModifier = process.platform === 'darwin' ? 'Meta' : 'Control';

export async function docx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Original paragraph</w:t></w:r></w:p><w:p><w:r><w:t>Separate words</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:style></w:styles>');
  return zip.generateAsync({ type: 'base64' });
}

/**
 * One test per file, so CI can run the files on separate shards. `register`
 * names its scenarios; each runs as a subtest on a fresh page, then closes and
 * reopens the document. WORD_SCENARIO=<part of a name> runs only the matches.
 */
export function wordTextTest(title, file, register) {
  const scenarios = [];
  register((name, fn) => { if (!process.env.WORD_SCENARIO || name.includes(process.env.WORD_SCENARIO)) scenarios.push([name, fn]); });
  // The round trips of one file take minutes on shared CI runners.
  // Keep individual control and save deadlines short.
  if (scenarios.length) test(title, { timeout: 400_000 }, t => run(t, file, scenarios));
}

async function run(t, file, scenarios) {
  const proof = process.env.PROOF_DIR ?? await mkdtemp(join(tmpdir(), 'memnoter-word-text-'));
  const harness = browserHarness(file);
  const server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
  const origin = `http://localhost:${server.httpServer.address().port}`;
  const requestedBrowser = process.env.BROWSER; process.env.BROWSER = 'chromium';
  const browser = await harness.webkit.launch();
  process.env.BROWSER = requestedBrowser ?? '';
  try {
    let page;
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
      await page.goto(`${origin}/files/word`);
      // The first load compiles the editor, which a busy CI runner can take several seconds over.
      await page.getByRole('toolbar', { name: 'Document formatting' }).waitFor({ timeout: 20000 }).catch(async error => { console.error(await page.locator('body').innerText()); await page.screenshot({ path: join(proof, 'failure.png'), timeout: 3000 }); throw error; });
    };
    let toolbar;
    const menuItem = label => page.getByRole('menuitem', {
      name: new RegExp('^' + RegExp.escape(label) + '(?: (?:Ctrl[+]|⌘).+)?$'),
    });
    // A menu slides and scales in, so a row clicked too early is the one above.
    const settleMenu = () => page.getByRole('menu').last().evaluate(element =>
      Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
    const tool = async name => {
      if (['Undo', 'Redo'].includes(name)) return page.getByRole('button', { name, exact: true }).click();
      if (['Bullet styles', 'Number styles', 'Checklist'].includes(name)) {
        await toolbar.getByRole('button', { name: 'List options', exact: true }).click();
        await settleMenu();
        return menuItem(name).click();
      }
      return toolbar.getByRole('button', { name, exact: true }).click();
    };
    const menu = async (name, item) => {
      await tool(name);
      await settleMenu();
      if (name === 'Page') {
        if (['Landscape', 'Portrait'].includes(item)) await page.getByRole('menuitem', { name: /^Orientation/ }).click();
        if (item === 'Narrow margins') { await page.getByRole('menuitem', { name: /^Margins/ }).click(); item = 'Narrow'; }
        if (item.endsWith(' columns')) await page.getByRole('menuitem', { name: /^Columns/ }).click();
      }
      if (item.startsWith('Section break (')) {
        await page.getByRole('menuitem', { name: 'Section break', exact: true }).click();
        item = item.includes('continuous') ? 'Continuous' : 'Next page';
      }
      await menuItem(item).waitFor();
      await settleMenu();
      await menuItem(item).click();
    };
    const parts = async () => JSZip.loadAsync(await page.evaluate(() => window.wordFixture.base64), { base64: true });
    const xml = async () => (await parts()).file('word/document.xml').async('string');
    const saved = async action => { const before = await page.evaluate(() => window.wordFixture.saves); await action(); await page.waitForFunction(before => window.wordFixture.saves > before, before, { timeout: 5000 }); return xml(); };
    const start = async (select = false) => {
      const line = page.locator('.word-editor .layout-page').getByText('Original paragraph', { exact: true }).last();
      // While the document loads, its text lies under the toolbar: a click by
      // coordinates opened the style menu instead of placing the caret.
      await page.locator('.word-engine:not([inert])').waitFor();
      const box = await line.boundingBox(); assert.ok(box);
      await line.click({ position: { x: 1, y: box.height / 2 } });
      await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
      await page.keyboard.press('Home');
      if (select) { await page.keyboard.press('Shift+End'); await page.waitForFunction(() => window.getSelection()?.toString() === 'Original paragraph'); }
    };
    for (const [name, fn] of scenarios) await t.test(name, async () => {
      await page?.close(); await open(); toolbar = page.getByRole('toolbar', { name: 'Document formatting' }); await start();
      try {
        await fn({ page, toolbar, origin, proof, menuItem, tool, menu, parts, xml, saved, start });
        if (new URL(page.url()).pathname === '/files/word') {
          await page.getByRole('button', { name: 'Files', exact: true }).first().click();
          // Leaving starts the last save. Let it finish before reading the file and reloading.
          await page.evaluate(async () => { const { flushAll } = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
          const persisted = await xml();
          await page.goto(`${origin}/files/word`); await toolbar.waitFor();
          assert.equal(await xml(), persisted);
        }
      } catch (error) { console.error(name, error.message, await page.locator('body').innerText()); throw error; }
      finally { await page.screenshot({ path: join(proof, name.replaceAll(/[^a-z0-9]/gi, '-') + '.png') }); }
    });
    console.log('Word text proof:', proof);
  } finally { await browser.close(); await server.close(); }
}
