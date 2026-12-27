import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wordTextTest } from './support/word-text.mjs';

wordTextTest('Word insert commands save OOXML', import.meta.url, scenario => {
  if (process.env.WORD_HEADER_FIXTURE) scenario('imported different first page header', async ({ page, toolbar, menu, parts, xml, saved }) => {
    const base64 = (await readFile(process.env.WORD_HEADER_FIXTURE)).toString('base64');
    await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
    await page.reload(); await toolbar.waitFor();
    assert.match(await xml(), /<w:titlePg/);
    const before = await parts(); const normalHeader = await before.file('word/header1.xml').async('string');
    await menu('Insert', 'Header'); await page.waitForTimeout(600); await saved(() => page.keyboard.type('First page edit'));
    const after = await parts(); assert.equal(await after.file('word/header1.xml').async('string'), normalHeader);
    assert.match(await after.file('word/header3.xml').async('string'), /First page edit/);
    await page.keyboard.press('Escape'); await page.reload(); await toolbar.waitFor(); assert.match(await (await parts()).file('word/header3.xml').async('string'), /First page edit/);
  });
  scenario('header footer and page number', async ({ page, menu, parts, xml, saved, start }) => {
    await menu('Insert', 'Header'); await page.waitForTimeout(600); await saved(() => page.keyboard.type('Header text')); await page.keyboard.press('Escape'); await page.waitForTimeout(600);
    await menu('Insert', 'Footer'); await page.waitForTimeout(600); await saved(() => page.keyboard.type('Footer text')); await saved(() => menu('Insert', 'Page number')); await page.keyboard.press('Escape'); await page.waitForTimeout(1200);
    const zip = await parts(); const values = await Promise.all(Object.keys(zip.files).filter(name => /word\/(header|footer).*xml$/.test(name)).map(name => zip.file(name).async('string')));
    assert.ok(values.some(part => part.includes('Header text')), JSON.stringify({names: Object.keys(zip.files), values, body: await xml()})); assert.ok(values.some(part => part.includes('Footer text') && part.includes('PAGE')), JSON.stringify({values, body: await xml()}));
    await start(); await saved(() => menu('Insert', 'Page break'));
    await page.locator('.layout-page').nth(1).waitFor();
    assert.match(await page.locator('.layout-page').first().innerText(), /Footer text1/);
    assert.match(await page.locator('.layout-page').nth(1).innerText(), /Footer text2/);
  });
  scenario('horizontal line is a paragraph bottom border', async ({ tool, menu, saved }) => {
    assert.match(await saved(() => menu('Insert', 'Horizontal line')), /<w:pBdr><w:bottom w:val="single"/);
    assert.doesNotMatch(await saved(() => tool('Undo')), /<w:pBdr>/);
  });
  for (const item of ['Page break', 'Section break (next page)', 'Section break (continuous)', 'Footnote', 'Endnote', 'Date']) scenario(item, async ({ tool, menu, saved }) => {
    const pattern = item === 'Page break' ? /w:type="page"/ : item.startsWith('Section') ? /<w:sectPr>/ : item === 'Date' ? /DATE/ : new RegExp('<w:' + item.toLowerCase() + 'Reference');
    assert.match(await saved(() => menu('Insert', item)), pattern); await saved(() => tool('Undo'));
  });
  scenario('symbol returns focus and saves', async ({ page, tool, menu, saved }) => {
    await menu('Insert', 'Symbol'); await page.getByRole('dialog').getByRole('textbox').fill('copyright');
    await page.getByRole('dialog').getByRole('button', { name: '©', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Insert', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
    assert.match(await saved(() => page.keyboard.type('after')), /©after/);
    await saved(() => tool('Undo'));
  });
  scenario('table of contents from real heading', async ({ page, menu, saved, start }) => {
    await start(true); await menu('Paragraph style', 'Heading 2'); await page.keyboard.press('Control+End'); assert.match(await saved(() => menu('Insert', 'Table of contents')), /PAGEREF _Toc/);
    await page.locator('.layout-page a[href^="#_Toc"]').first().click();
    assert.match(await saved(() => page.keyboard.type('Jumped ')), /w:val="Heading2"[\s\S]*?Jumped Original paragraph/);
  });
  for (const representation of ['fields', 'block content control']) scenario('update table of contents ' + representation + ' current headings pages undo reopen', async ({ page, toolbar, tool, menu, parts, xml, saved, proof }) => {
    const fixture = await parts();
    fixture.file('word/document.xml', (await xml()).replace('w:val="Normal"', 'w:val="Heading2"').replace('<w:sectPr>', '<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:pageBreakBefore/></w:pPr><w:r><w:t>Later heading</w:t></w:r></w:p><w:p><w:r><w:t>Contents here</w:t></w:r></w:p><w:sectPr>'));
    const base64 = await fixture.generateAsync({ type: 'base64' });
    await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
    await page.reload(); await toolbar.waitFor();
    await page.locator('.word-editor .layout-page').getByText('Contents here', { exact: true }).last().click();
    await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await saved(() => page.keyboard.press('Backspace'));
    await saved(() => menu('Insert', 'Table of contents'));
    if (representation === 'block content control') {
      const zip = await parts(); const value = await xml();
      const tocParagraphs = (value.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) ?? []).filter(paragraph => /<w:t>Contents<\/w:t>|PAGEREF _Toc/.test(paragraph)).join('');
      zip.file('word/document.xml', value.replace(tocParagraphs, '<w:sdt><w:sdtPr><w:id w:val="99"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' + tocParagraphs + '</w:sdtContent></w:sdt>'));
      const base64 = await zip.generateAsync({ type: 'base64' });
      await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
      await page.reload(); await toolbar.waitFor();
    }
    await page.locator('.word-editor .layout-page').getByText('Separate words', { exact: true }).last().click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await saved(() => menu('Paragraph style', 'Heading 2'));
    await page.locator('.layout-page').getByText('Original paragraph', { exact: true }).first().click(); await page.keyboard.press('Home'); await saved(() => page.keyboard.type('Revised '));
    const before = await xml();
    const updated = await saved(() => menu('Insert', 'Update table of contents'));
    assert.equal((updated.match(/PAGEREF _Toc/g) ?? []).length, 3);
    assert.equal((updated.match(/<w:t>Contents<\/w:t>/g) ?? []).length, 1);
    assert.match(updated, /<w:t>Revised Original paragraph<\/w:t>/);
    assert.match(updated, /<w:t>Separate words<\/w:t>/);
    assert.match(updated, /<w:t>2<\/w:t>/);
    if (representation === 'block content control') assert.match(updated, /<w:docPartGallery w:val="Table of Contents"/);
    await page.locator('.layout-page').getByText('Contents', { exact: true }).last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(proof, 'updated-toc-' + representation.replaceAll(' ', '-') + '.png') });
    assert.equal(await saved(() => tool('Undo')), before);
    await saved(() => tool('Redo'));
    await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), updated);
    const entry = page.locator('.layout-page a[href^="#_Toc"]').first(); await entry.click({ button: 'right' });
    await page.getByRole('button', { name: 'Update table of contents', exact: true }).waitFor();
    await saved(() => page.getByRole('button', { name: 'Update table of contents', exact: true }).click());
    assert.equal(((await xml()).match(/<w:t>Contents<\/w:t>/g) ?? []).length, 1);
    await page.locator('.layout-page').getByText('Revised Original paragraph', { exact: true }).first().click();
    await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await saved(() => menu('Paragraph style', 'Normal text'));
    const beforeRemoval = await xml();
    const removed = await saved(() => menu('Insert', 'Update table of contents'));
    assert.equal((removed.match(/PAGEREF _Toc/g) ?? []).length, 2);
    assert.equal(await saved(() => tool('Undo')), beforeRemoval);
  });
});
