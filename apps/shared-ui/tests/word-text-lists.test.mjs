import assert from 'node:assert/strict';
import { join } from 'node:path';
import { wordTextTest } from './support/word-text.mjs';

wordTextTest('Word lists save OOXML', import.meta.url, scenario => {
  scenario('lists nesting and exit', async ({ page, tool, saved, start }) => {
    await start(true); assert.match(await saved(() => tool('Bullets')), /<w:numPr>/);
    for (let level = 1; level <= 3; level++) assert.match(await saved(() => page.keyboard.press('Tab')), new RegExp('w:ilvl w:val="' + level + '"'));
    for (let level = 2; level >= 0; level--) assert.match(await saved(() => page.keyboard.press('Shift+Tab')), new RegExp('w:ilvl w:val="' + level + '"'));
    await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    assert.match(await saved(() => page.keyboard.type('Outside list')), /Outside list/);
    await start(); assert.doesNotMatch(await saved(() => page.keyboard.press('Backspace')), /<w:numPr>/);
  });
  for (const [kind, preset, markers, formats, rendered] of [
    ['Bullet styles', 'Bullets \u2022 ○ ■', ['\u2022', '○', '■'], ['bullet'], '■'],
    ['Bullet styles', 'Dash bullets', ['–'], ['bullet'], '–'],
    ['Bullet styles', 'Arrow bullets', ['➔'], ['bullet'], '➔'],
    ['Number styles', '1. a. i.', ['%1.', '%2.', '%3.'], ['decimal', 'lowerLetter', 'lowerRoman'], 'i.'],
    ['Number styles', '1) a) i)', ['%1)', '%2)', '%3)'], ['decimal', 'lowerLetter', 'lowerRoman'], 'i)'],
    ['Number styles', 'A. 1. a.', ['%1.', '%2.', '%3.'], ['upperLetter', 'decimal', 'lowerLetter'], 'a.'],
    ['Number styles', 'I. A. 1.', ['%1.', '%2.', '%3.'], ['upperRoman', 'upperLetter', 'decimal'], '1.'],
    ['Number styles', '1. 1.1 1.1.1', ['%1', '%1.%2', '%1.%2.%3'], ['decimal'], '1.1.1'],
  ]) scenario('list preset ' + preset, async ({ page, toolbar, tool, parts, xml, saved, proof }) => {
    const before = await xml();
    const applied = await saved(async () => { await tool(kind); await page.getByRole('menuitem', { name: preset, exact: true }).waitFor(); if (preset === 'Bullets \u2022 ○ ■' || preset === '1. a. i.') { await page.getByRole('menu').last().evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished))); await page.screenshot({ path: join(proof, kind.replaceAll(' ', '-') + '.png') }); } await page.getByRole('menuitem', { name: preset, exact: true }).click(); }); assert.match(applied, /<w:numPr>/);
    const numbering = await (await parts()).file('word/numbering.xml').async('string');
    assert.equal((numbering.match(/<w:lvl w:ilvl=/g) ?? []).length, 9);
    for (const marker of markers) assert.ok(numbering.includes(`w:val="${marker}"`), numbering);
    const levels = numbering.match(/<w:lvl\b[^>]*>[\s\S]*?<\/w:lvl>/g); assert.equal(levels.length, 9);
    for (let level = 0; level < 9; level++) assert.ok(levels[level].includes(`<w:numFmt w:val="${formats[level % formats.length]}"`), levels[level]);
    assert.equal(await saved(() => tool('Undo')), before);
    await saved(() => tool('Redo'));
    for (let level = 1; level <= 2; level++) assert.match(await saved(() => page.keyboard.press('Tab')), new RegExp('w:ilvl w:val="' + level + '"'));
    assert.equal((await page.locator('.layout-list-marker').first().innerText()).trim(), rendered);
    await page.reload(); await toolbar.waitFor();
    assert.equal(await (await parts()).file('word/numbering.xml').async('string'), numbering);
  });
  scenario('list preset changes existing list together preserving levels', async ({ page, tool, menu, xml, saved }) => {
    await tool('Bullets'); await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.type('Nested item'); await saved(() => page.keyboard.press('Tab'));
    const before = await xml();
    const value = await saved(() => menu('Number styles', '1) a) i)'));
    assert.equal((value.match(/<w:numPr>/g) ?? []).length, 2);
    assert.match(value, /w:ilvl w:val="1"/);
    const ids = [...value.matchAll(/<w:numId w:val="(\d+)"/g)].map(match => match[1]); assert.equal(new Set(ids).size, 1);
    assert.equal(await saved(() => tool('Undo')), before);
  });
});
