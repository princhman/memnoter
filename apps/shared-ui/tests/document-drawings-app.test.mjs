import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { newLatex } from './support/latex-app.mjs';
import { drawingInk } from '../src/lib/drawing-png.ts';

// Insert → Drawing opens the notes drawing sheet and places the drawing as a picture.
const harness = browserHarness(import.meta.url);
const proof = process.env.DRAWING_PROOF;

async function docx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before the sketch</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({ type: 'base64' });
}
function install({ record, base64 }) {
  window.store = { base64, saves: 0 };
  window.assets = {};
  window.installTestBridge({ tauri: { invoke: async (command, args) => {
    if (command.startsWith('plugin:')) return 1;
    if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
    if (command === 'get_content') return { state: [], updates: [], files: [] };
    if (command === 'list_documents') return [{ ...record }];
    if (command === 'read_document_content') return { contentId: record.contentId, base64: window.store.base64 };
    if (command === 'save_document_content') { window.store.base64 = args.bytesBase64; record.contentId = 'save-' + ++window.store.saves; return { ...record }; }
    if (command === 'publish_document') return { ...record };
    if (command === 'save_file') { const id = crypto.randomUUID(); window.assets[id] = args.bytes; return { id, path: id, file_type: args.mimeType }; }
    if (command === 'read_file') return { bytes: window.assets[args.fileId] };
    return [];
  } } });
}
async function open(record, base64) {
  const server = await harness.createServer({ logLevel: 'error' });
  await server.listen();
  const browser = await harness.webkit.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(20_000);
  if (record) await page.addInitScript(install, { record, base64 });
  return { page, url: `http://localhost:${server.httpServer.address().port}` };
}
async function sketch(page, name, y = 80) {
  const paper = page.getByLabel('Drawing paper');
  await paper.waitFor();
  const box = await paper.boundingBox();
  await page.mouse.move(box.x + 80, box.y + y); await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + y + 80, { steps: 10 }); await page.mouse.move(box.x + 120, box.y + y + 140, { steps: 10 }); await page.mouse.up();
  if (proof) await page.screenshot({ path: `${proof}/${name}.png` });
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await paper.waitFor({ state: 'detached' });
}
// The picture carries its ink: every stroke drawn in the sheet, across edits.
const strokes = async png => JSON.parse(new TextDecoder().decode(await drawingInk(png))).portable.strokes.length;
const media = async (zip, pattern) => zip.file(Object.keys(zip.files).find(name => pattern.test(name))).async('uint8array');
const saved = async (page, count) => {
  await page.keyboard.press('Control+s');
  await page.waitForFunction(count => window.store.saves > count, count, { timeout: 30_000 });
  return JSZip.loadAsync(await page.evaluate(() => window.store.base64), { base64: true });
};

test('Word inserts a drawing from the drawing sheet and edits it again', { timeout: 180_000 }, async () => {
  const { page, url } = await open({ id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Essay.docx', kind: 'docx', size: 100, pageCount: null, createdAt: 0, available: true, contentId: 'v1' }, await docx());
  await page.goto(`${url}/files/word`);
  await page.locator('.layout-page').getByText('Before the sketch').click();
  await page.keyboard.press('End');
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Drawing' }).click();
  await sketch(page, 'word-1-sheet');
  const picture = page.locator('.layout-page img').first();
  await picture.waitFor();
  if (proof) await page.screenshot({ path: `${proof}/word-2-document.png` });
  let zip = await saved(page, await page.evaluate(() => window.store.saves));
  assert.match(await zip.file('word/document.xml').async('string'), /Before the sketch[\s\S]*<w:drawing>[\s\S]*name="Memnoter drawing"/);
  assert.equal(await strokes(await media(zip, /^word\/media\/.+\.png$/)), 1);

  await page.evaluate(() => { window.firstSrc = document.querySelector('.layout-page img')?.getAttribute('src'); });
  await picture.click();
  await page.getByRole('button', { name: 'Image actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit drawing', exact: true }).click();
  await sketch(page, 'word-3-reopened', 300);
  await page.waitForFunction(() => document.querySelector('.layout-page img')?.getAttribute('src') !== window.firstSrc);
  zip = await saved(page, await page.evaluate(() => window.store.saves));
  const pngs = Object.keys(zip.files).filter(name => /^word\/media\/.+\.png$/.test(name));
  const counts = await Promise.all(pngs.map(async name => strokes(await zip.file(name).async('uint8array'))));
  assert.ok(counts.includes(2), `the edited drawing keeps both strokes (${counts})`);
  if (proof) await page.screenshot({ path: `${proof}/word-4-edited.png` });
});

test('slides insert a drawing from the drawing sheet and edit it again', { timeout: 180_000 }, async () => {
  const source = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
  const { page, url } = await open({ id: 'deck', moduleId: 'module', moduleName: 'Notes', name: 'Lecture.pptx', kind: 'pptx', size: source.length, pageCount: null, createdAt: 0, available: true, contentId: 'v1' }, source.toString('base64'));
  await page.goto(`${url}/files/deck`);
  await page.locator('.presentation-canvas .pptx-surface__slide').waitFor();
  await page.getByRole('button', { name: 'Drawing', exact: true }).click();
  await sketch(page, 'slides-1-sheet');
  const edit = page.getByRole('button', { name: 'Edit drawing', exact: true });
  await edit.waitFor();
  if (proof) await page.screenshot({ path: `${proof}/slides-2-slide.png` });
  await edit.click();
  await sketch(page, 'slides-3-reopened', 300);
  // The new picture goes in once it decodes; save until the deck holds it.
  let counts = [], slide = '';
  for (let attempt = 0; attempt < 10 && !counts.includes(2); attempt++) {
    await page.waitForTimeout(300);
    const zip = await saved(page, await page.evaluate(() => window.store.saves)).catch(() => null);
    if (!zip) continue;
    slide = await zip.file('ppt/slides/slide1.xml').async('string');
    const pngs = Object.keys(zip.files).filter(name => /^ppt\/media\/.+\.png$/.test(name));
    counts = await Promise.all(pngs.map(async name => drawingInk(await zip.file(name).async('uint8array')).then(ink => ink && JSON.parse(new TextDecoder().decode(ink)).portable.strokes.length)));
  }
  if (proof) await page.screenshot({ path: `${proof}/slides-4-edited.png` });
  assert.match(slide, /<p:pic>[\s\S]*name="Memnoter drawing [0-9a-f]{8}"/, 'the first slide holds the named drawing');
  assert.ok(counts.includes(2), `the edited drawing keeps both strokes (${counts})`);
});

test('LaTeX adds a drawing at the caret and edits it again', { timeout: 180_000 }, async () => {
  const { page, url } = await open();
  await newLatex(page, url);
  await page.locator('.cm-line').filter({ hasText: 'Write your article here.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Drawing' }).click();
  await sketch(page, 'latex-1-sheet');
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('\\includegraphics[width=\\linewidth]{drawing.png}'));
  if (proof) await page.screenshot({ path: `${proof}/latex-2-source.png` });
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit drawing' }).click();
  await sketch(page, 'latex-3-reopened', 300);
  await page.evaluate(async () => { const { flushAll } = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
  const project = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), { base64: true });
  const png = await project.file('drawing.png').async('uint8array');
  assert.deepEqual([...png.slice(1, 4)].map(code => String.fromCharCode(code)).join(''), 'PNG');
  assert.equal(await strokes(png), 2, 'the edited drawing replaces the file and keeps both strokes');
});
