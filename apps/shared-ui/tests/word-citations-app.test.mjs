import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { citationDocx } from './support/citation-docx.mjs';

const harness = browserHarness(import.meta.url);
const references = [
  { id: 'r1', citationKey: 'lee2019', csl: { type: 'article-journal', title: 'Spacing effects in long-term retention', author: [{ family: 'Lee', given: 'Min' }, { family: 'Park', given: 'Ji-woo' }], issued: { 'date-parts': [[2019]] }, 'container-title': 'Memory', volume: 12, issue: 3, page: '1-9', DOI: '10.1080/0965821' } },
  { id: 'r2', citationKey: 'nguyen2021', csl: { type: 'book', title: 'Retrieval Practice', author: [{ family: 'Nguyen', given: 'An' }], issued: { 'date-parts': [[2021]] }, publisher: 'MIT Press' } },
];

test('Word citations insert through the app and save as Word fields with sources', { timeout: 180_000 }, async () => {
  const server = await harness.createServer({ logLevel: 'error' });
  await server.listen();
  const browser = await harness.webkit.launch();
  const openWord = async base64 => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(20_000);
    await page.addInitScript(({ base64, references }) => {
      localStorage.setItem('app-preference:references', 'true');
      window.moduleReferences = { groups: [], references: references.map(({ id, citationKey, csl }) => ({ id, module_id: 'module', group_id: null, citation_key: citationKey, csl, saved_page_file_id: null, created_at: 0, updated_at: 0 })) };
      const record = { id: 'word', moduleId: 'module', moduleName: 'Psychology', name: 'Essay.docx', kind: 'docx', size: 100, createdAt: 0, available: true, contentId: 'base' };
      window.wordSave = { base64, saves: 0 };
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'references') return window.moduleReferences;
        if (command === 'modules') return [{ id: 'module', name: 'Psychology' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: wordSave.base64 };
        if (command === 'save_document_content') { wordSave.base64 = args.bytesBase64; record.contentId = 'save-' + ++wordSave.saves; return { ...record }; }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    }, { base64, references });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    await page.locator('.word-engine:visible .layout-page').first().waitFor();
    await page.waitForFunction(() => !document.querySelector('.word-loading'));
    return page;
  };
  const page = await openWord(Buffer.from(await citationDocx()).toString('base64'));
  await page.locator('.layout-page').getByText('Tail paragraph', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' as later work shows ', { delay: 20 });

  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Citation…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert citation' });
  await dialog.getByRole('option', { name: /Spacing effects/ }).click();
  await dialog.getByRole('option', { name: /Retrieval Practice/ }).click();
  const proof = process.env.CITATION_PROOF;
  if (proof) { await mkdir(proof, { recursive: true }); await page.screenshot({ path: join(proof, 'word-1-picker.png') }); }
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.locator('.layout-page').getByText('(Lee & Park, 2019; Nguyen, 2021)').waitFor();

  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Update citations and bibliography' }).click();
  await page.locator('.layout-page').getByText(/^Nguyen, A\. \(2021\)\. Retrieval Practice\. MIT Press\.$/).waitFor();
  await page.locator('.layout-page').getByText(/^Smith, J\. \(2020\)\. Memory and Learning\./).waitFor();
  await page.getByRole('menu').waitFor({ state: 'detached' });
  if (proof) await page.screenshot({ path: join(proof, 'word-2-document.png') });

  const saves = await page.evaluate(() => wordSave.saves);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(count => wordSave.saves > count, saves, { timeout: 30_000 }).catch(() => {});
  await page.waitForFunction(() => wordSave.saves > 0);
  const bytes = Buffer.from(await page.evaluate(() => wordSave.base64), 'base64');
  if (proof) await writeFile(join(proof, 'word-citations.docx'), bytes);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /<w:sdt><w:sdtPr>(?:(?!<\/w:sdtPr>).)*<w:citation\/>(?:(?!<\/w:sdtPr>).)*<\/w:sdtPr><w:sdtContent><w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText[^>]*> CITATION lee2019 \\l 1033  \\m nguyen2021 ?<\/w:instrText>/);
  assert.match(xml, /Tail paragraph as later work shows <\/w:t><\/w:r><w:sdt><w:sdtPr>/, 'the citation sits at the caret');
  assert.match(xml, /CITATION Smi20/, "Word's citation is kept");
  assert.match(xml, /<w:docPartGallery w:val="Bibliographies"\/>/);
  assert.match(xml, /BIBLIOGRAPHY [\s\S]*Lee, M\., &amp; Park, J\.-W\. \(2019\)[\s\S]*Nguyen, A\. \(2021\)[\s\S]*Smith, J\. \(2020\)[\s\S]*w:fldCharType="end"/);
  const sources = await zip.file('customXml/item1.xml').async('string');
  for (const tag of ['Smi20', 'lee2019', 'nguyen2021']) assert.match(sources, new RegExp(`<b:Tag>${tag}</b:Tag>`));

  // This document only: IEEE, while Settings stays on APA.
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Citation style/ }).click();
  await page.getByRole('menuitem', { name: 'IEEE', exact: true }).hover();
  if (proof) await page.screenshot({ path: join(proof, 'word-3-style-menu.png') });
  await page.getByRole('menuitem', { name: 'IEEE', exact: true }).click();
  await page.locator('.layout-page').getByText('Tail paragraph as later work shows [2], [3]').waitFor();
  await page.locator('.layout-page').getByText(/^\[1\] J\. Smith/).waitFor();
  if (proof) await page.screenshot({ path: join(proof, 'word-4-own-style.png') });
  const before = await page.evaluate(() => wordSave.saves);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(count => wordSave.saves > count, before, { timeout: 30_000 });
  const styled = await JSZip.loadAsync(Buffer.from(await page.evaluate(() => wordSave.base64), 'base64'));
  assert.match(await styled.file('docProps/custom.xml').async('string'), /name="MemnoterCitationStyle"><vt:lpwstr>ieee</);
  assert.match(await styled.file('customXml/item1.xml').async('string'), /SelectedStyle="\\IEEE2006OfficeOnline\.xsl"/, "Word's own style follows the document's");
  assert.equal(await page.evaluate(() => localStorage.getItem('app-preference:citationStyle')), null, 'Settings keeps its style');

  // Reopened, the document keeps its own style.
  const saved = await page.evaluate(() => wordSave.base64);
  await page.close();
  const reopened = await openWord(saved);
  await reopened.getByRole('button', { name: 'Insert', exact: true }).click();
  await reopened.getByRole('menuitem', { name: /^Citation style.*IEEE/ }).waitFor();
});
