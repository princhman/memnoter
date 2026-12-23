import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { newLatex } from './support/latex-app.mjs';

const harness = browserHarness(import.meta.url);
const references = [
  { id: 'r1', citationKey: 'lee2019', csl: { type: 'article-journal', title: 'Spacing effects in long-term retention', author: [{ family: 'Lee', given: 'Min' }, { family: 'Park', given: 'Ji-woo' }], issued: { 'date-parts': [[2019]] }, 'container-title': 'Memory' } },
  { id: 'r2', citationKey: 'nguyen2021', csl: { type: 'book', title: 'Retrieval Practice', author: [{ family: 'Nguyen', given: 'An' }], issued: { 'date-parts': [[2021]] }, publisher: 'MIT Press' } },
];

test('\\cite completes from the module references and writes them as a .bib', { timeout: 180_000 }, async () => {
  const server = await harness.createServer({ logLevel: 'error' });
  await server.listen();
  const browser = await harness.webkit.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(20_000);
  await page.addInitScript(references => {
    localStorage.setItem('app-preference:references', 'true');
    window.moduleReferences = { groups: [], references: references.map(({ id, citationKey, csl }) => ({ id, module_id: 'module', group_id: null, citation_key: citationKey, csl, saved_page_file_id: null, created_at: 0, updated_at: 0 })) };
  }, references);
  await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
  await page.locator('.cm-content').click();
  await page.locator('.cm-line').filter({ hasText: 'Write your article here.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' As shown \\cite{ngu', { delay: 30 });
  const option = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'nguyen2021' });
  await option.waitFor();
  assert.match(await option.textContent(), /Nguyen, 2021/);
  const proof = process.env.CITATION_PROOF;
  if (proof) { await mkdir(proof, { recursive: true }); await page.screenshot({ path: join(proof, 'latex-1-cite.png') }); }
  await option.click();
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('\\cite{nguyen2021'));
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Update references.bib' }).click();
  await page.getByText(/references\.bib updated/).waitFor();
  if (proof) await page.screenshot({ path: join(proof, 'latex-2-bib.png') });
  await page.evaluate(async () => { const { flushAll } = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
  const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), { base64: true });
  assert.match(await saved.file('main.tex').async('string'), /\\cite\{nguyen2021/);
  const bib = await saved.file('references.bib').async('string');
  assert.match(bib, /@article\{lee2019,[\s\S]*@book\{nguyen2021,[\s\S]*author = \{Nguyen, An\}/);
});
