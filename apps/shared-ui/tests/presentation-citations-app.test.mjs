import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

const harness = browserHarness(import.meta.url);
const references = [
  { id: 'r1', citationKey: 'lee2019', csl: { type: 'article-journal', title: 'Spacing effects in long-term retention', author: [{ family: 'Lee', given: 'Min' }, { family: 'Park', given: 'Ji-woo' }], issued: { 'date-parts': [[2019]] }, 'container-title': 'Memory', volume: 12, issue: 3, page: '1-9' } },
  { id: 'r2', citationKey: 'nguyen2021', csl: { type: 'book', title: 'Retrieval Practice', author: [{ family: 'Nguyen', given: 'An' }], issued: { 'date-parts': [[2021]] }, publisher: 'MIT Press' } },
];

test('slides take an in-text citation and a references slide that PowerPoint keeps', { timeout: 180_000 }, async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const server = await harness.createServer({ logLevel: 'error' });
  await server.listen();
  const browser = await harness.webkit.launch();
  const openDeck = async base64 => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(20_000);
    await page.addInitScript(({ base64, references }) => {
      localStorage.setItem('app-preference:references', 'true');
      window.moduleReferences = { groups: [], references: references.map(({ id, citationKey, csl }) => ({ id, module_id: 'module', group_id: null, citation_key: citationKey, csl, saved_page_file_id: null, created_at: 0, updated_at: 0 })) };
      const record = { id: 'deck', moduleId: 'module', moduleName: 'Psychology', name: 'Lecture.pptx', kind: 'pptx', size: 39083, pageCount: null, createdAt: 0, available: true, contentId: 'v1' };
      window.deck = { base64, saves: 0 };
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'references') return window.moduleReferences;
        if (command === 'modules') return [{ id: 'module', name: 'Psychology' }];
        if (command === 'get_content') return { state: [], updates: [], files: [] };
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: deck.base64 };
        if (command === 'save_document_content') { deck.base64 = args.bytesBase64; record.contentId = 'save-' + ++deck.saves; return { ...record }; }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    }, { base64, references });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/deck`);
    await page.locator('.presentation-canvas .pptx-surface__slide').waitFor();
    return page;
  };
  const page = await openDeck(source.toString('base64'));
  const title = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
  const bounds = await title.boundingBox();
  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.keyboard.press('End');
  await page.keyboard.type(' ', { delay: 25 });
  await page.getByRole('button', { name: 'Citation', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert citation' });
  await dialog.getByRole('option', { name: /Spacing effects/ }).click();
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('(Lee & Park, 2019)'));
  const proof = process.env.CITATION_PROOF;
  if (proof) { await mkdir(proof, { recursive: true }); await page.screenshot({ path: join(proof, 'slides-1-citation.png') }); }
  await page.getByRole('button', { name: 'References slide', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('Lee, M., & Park, J.-W. (2019).'));
  await page.keyboard.press('Escape');
  if (proof) await page.screenshot({ path: join(proof, 'slides-2-references.png') });
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => deck.saves > 0, null, { timeout: 30_000 });
  const bytes = Buffer.from(await page.evaluate(() => deck.base64), 'base64');
  if (proof) await writeFile(join(proof, 'slides-citations.pptx'), bytes);
  const zip = await JSZip.loadAsync(bytes);
  const slides = await Promise.all(Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).map(async name => [name, await zip.file(name).async('string')]));
  assert.ok(slides.some(([, xml]) => /Title of the first slide[\s\S]*\(Lee &amp; Park, 2019\)/.test(xml)), 'the citation follows the title text');
  const list = slides.find(([, xml]) => xml.includes('Spacing effects in long-term retention'));
  assert.ok(list, 'a slide lists the reference');
  assert.match(list[1], /<a:t>References<\/a:t>[\s\S]*<a:t>Lee, M., &amp; Park, J.-W. \(2019\)\. Spacing effects in long-term retention\. Memory, 12\(3\), 1–9\.<\/a:t>/);
  assert.ok(!list[1].includes('Nguyen'), 'only cited works are listed');

  // The deck's own style: kept in the file, used by the next citation.
  await page.getByRole('button', { name: 'Citation style', exact: true }).click();
  await page.getByRole('menuitem', { name: 'MLA 9', exact: true }).click();
  await page.getByRole('button', { name: 'Citation', exact: true }).click();
  await page.getByRole('dialog', { name: 'Insert citation' }).getByRole('option', { name: /Retrieval Practice/ }).click();
  await page.getByRole('dialog', { name: 'Insert citation' }).getByRole('button', { name: 'Insert', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('(Nguyen)'));
  const saves = await page.evaluate(() => deck.saves);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(count => deck.saves > count, saves, { timeout: 30_000 });
  const styled = await JSZip.loadAsync(Buffer.from(await page.evaluate(() => deck.base64), 'base64'));
  assert.match(await styled.file('docProps/custom.xml').async('string'), /name="MemnoterCitationStyle"><vt:lpwstr>mla</);
  // The citation made before the change and the references slide take the new style too.
  const canvas = () => page.evaluate(() => document.querySelector('.presentation-canvas')?.textContent ?? '');
  assert.ok(!(await canvas()).includes('(Lee & Park, 2019)'), 'the earlier citation is rewritten');
  assert.ok(!(await canvas()).includes('Lee, M., & Park, J.-W. (2019).'), 'the references slide is rewritten');
  const custom = await styled.file('docProps/custom.xml').async('string');
  assert.match(custom, /name="MemnoterCitations"><vt:lpwstr>\[\["r1"\],\["r2"\]\]</);

  // Reopened, the deck still knows what it cites: IEEE numbers Nguyen [2], not [1].
  const saved = await page.evaluate(() => deck.base64);
  await page.close();
  const reopened = await openDeck(saved);
  await reopened.getByRole('button', { name: 'Citation style', exact: true }).click();
  await reopened.getByRole('menuitem', { name: 'IEEE', exact: true }).click();
  await reopened.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('Title of the first slide [1]'));
  const subtitle = reopened.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
  const box = await subtitle.boundingBox();
  await reopened.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await reopened.keyboard.press('End');
  await reopened.keyboard.type(' ', { delay: 25 });
  await reopened.getByRole('button', { name: 'Citation', exact: true }).click();
  await reopened.getByRole('dialog', { name: 'Insert citation' }).getByRole('option', { name: /Retrieval Practice/ }).click();
  await reopened.getByRole('dialog', { name: 'Insert citation' }).getByRole('button', { name: 'Insert', exact: true }).click();
  await reopened.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('[1] [2]'));
  if (proof) await reopened.screenshot({ path: join(proof, 'slides-3-reopened-ieee.png') });
  const count = await reopened.evaluate(() => deck.saves);
  await reopened.keyboard.press('Control+s');
  await reopened.waitForFunction(count => deck.saves > count, count, { timeout: 30_000 });
  const final = await JSZip.loadAsync(Buffer.from(await reopened.evaluate(() => deck.base64), 'base64'));
  const xml = (await Promise.all(Object.keys(final.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).map(name => final.file(name).async('string')))).join('');
  assert.ok(!xml.includes('(Nguyen)') && !xml.includes('Lee and Park'), 'citations from before the reopen are rewritten');
  assert.ok(!xml.includes('[3]'), 'a work cited again keeps its number');
});
