import assert from 'node:assert/strict';
import { nativeModifier, wordTextTest } from './support/word-text.mjs';

wordTextTest('Word formatting, layout and review controls save OOXML', import.meta.url, scenario => {
  scenario('checklist click enter undo and reopen', async ({ page, toolbar, tool, parts, xml, saved, start }) => {
    await saved(() => tool('Checklist'));
    const unchecked = await xml();
    const first = page.locator('.layout-page [role=checkbox]').first(); await first.waitFor();
    await saved(() => first.click());
    await page.locator('.layout-page [role=checkbox][aria-checked=true]').waitFor();
    assert.equal(await saved(() => tool('Undo')), unchecked);
    await saved(() => tool('Redo'));
    await start(); await page.keyboard.press('End'); await page.keyboard.press('Enter'); await saved(() => page.keyboard.type('Next task'));
    assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=true]').count(), 1);
    assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=false]').count(), 1);
    const persisted = await xml();
    const numbering = await (await parts()).file('word/numbering.xml').async('string'); assert.match(numbering, /w:val="☐"/); assert.match(numbering, /w:val="☑"/);
    await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), persisted);
    // The toolbar can be ready before the reopened document has painted.
    await page.locator('.layout-page [role=checkbox][aria-checked=true]').waitFor();
    assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=true]').count(), 1);
    await saved(() => page.locator('.layout-page [role=checkbox][aria-checked=false]').click());
    assert.equal(await page.locator('.layout-page [role=checkbox][aria-checked=true]').count(), 2);
  });
  scenario('numbering selected paragraphs restart continue', async ({ page, tool, menu, saved }) => {
    await page.keyboard.press('Control+Shift+End'); assert.equal(((await saved(() => tool('Numbering'))).match(/<w:numPr>/g) ?? []).length, 2);
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Control+End'); await saved(() => menu('List options', 'Restart numbering'));
    await menu('List options', 'Continue numbering');
  });
  for (const trigger of ['1. ', '- ']) scenario('autoformat ' + trigger, async ({ page, saved }) => assert.match(await saved(() => page.keyboard.type(trigger)), /<w:numPr>/));
  scenario('layout whole document and caret section undo reopen', async ({ page, toolbar, tool, menu, parts, xml, saved, start }) => {
    const zip = await parts();
    zip.file('word/document.xml', (await xml()).replace('</w:pPr>', '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:pPr>'));
    const base64 = await zip.generateAsync({ type: 'base64' });
    await page.evaluate(base64 => { const state = window.wordFixture; state.base64 = base64; localStorage.setItem('word-fixture', JSON.stringify(state)); }, base64);
    await page.reload(); await toolbar.waitFor(); await start();
    const whole = await saved(() => menu('Page', 'Landscape'));
    assert.equal((whole.match(/w:w="15840" w:h="12240"/g) ?? []).length, 2);
    await saved(() => tool('Undo'));
    for (const [item, pattern] of [['Narrow margins', /w:left="720"/g], ['2 columns', /<w:cols><w:col [^>]*\/><w:col [^>]*\/><\/w:cols>/g]]) {
      for (const [scope, count] of [['Whole document', 2], ['This section', 1]]) {
        await menu('Page', scope); const value = await saved(() => menu('Page', item)); assert.equal((value.match(pattern) ?? []).length, count, `${item} ${scope}: ${value}`); await saved(() => tool('Undo'));
      }
    }
    for (const [scope, count] of [['Whole document', 2], ['This section', 1]]) {
      await menu('Page', 'Page setup…'); await page.getByRole('dialog').getByRole('button', { name: 'Apply to', exact: true }).click(); await page.getByRole('menuitem', { name: scope, exact: true }).click();
      await page.getByRole('dialog').getByLabel(/Width \(/).fill('8');
      const value = await saved(() => page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click()); assert.equal((value.match(/w:w="11520"/g) ?? []).length, count); await saved(() => tool('Undo'));
    }
    await menu('Page', 'This section');
    const one = await saved(() => menu('Page', 'Landscape'));
    assert.equal((one.match(/w:w="15840" w:h="12240"/g) ?? []).length, 1);
    assert.equal((one.match(/w:w="12240" w:h="15840"/g) ?? []).length, 1);
    assert.match(one.slice(0, one.indexOf('</w:pPr>')), /w:w="15840" w:h="12240"/);
    await page.locator('.word-editor .layout-page').getByText('Separate words', { exact: true }).last().click();
    const second = await saved(() => menu('Page', 'Narrow margins'));
    const sections = second.match(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g);
    assert.equal(sections.length, 2); assert.doesNotMatch(sections[0], /w:left="720"/); assert.match(sections[1], /w:left="720"/);
    await page.reload(); await toolbar.waitFor(); assert.equal(await xml(), second);
  });
  scenario('suggesting text and formatting', async ({ page, tool, saved }) => {
    await page.getByRole('button', { name: 'Editing', exact: true }).click(); await page.getByRole('menuitem', { name: 'Suggesting', exact: true }).click(); await page.waitForTimeout(300);
    assert.match(await saved(() => page.keyboard.type('Suggested')), /<w:ins[ >]/); await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End'); assert.match(await saved(() => tool('Bold')), /w:rPrChange/);
  });
  scenario('find replace colours zoom ruler viewing', async ({ page, toolbar, xml, saved }) => {
    await page.keyboard.press(`${nativeModifier}+Alt+f`);
    await page.getByRole('textbox', { name: 'Find', exact: true }).fill('Original');
    await page.getByRole('textbox', { name: 'Replace with', exact: true }).fill('Changed');
    assert.match(await saved(() => page.getByRole('button', { name: 'Replace', exact: true }).click()), /Changed paragraph/);
    await page.getByRole('textbox', { name: 'Find', exact: true }).fill('paragraph'); await page.getByRole('textbox', { name: 'Replace with', exact: true }).fill('section');
    assert.match(await saved(() => page.getByRole('button', { name: 'Replace all', exact: true }).click()), /Changed section/);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Actual size/ }).click();
    for (let step = 0; step < 5; step++) await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    assert.equal(await page.getByLabel('Zoom level', { exact: true }).innerText(), '150%');
    await page.getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('menuitem', { name: 'Ruler', exact: true }).click();
    await page.locator('.docx-horizontal-ruler').waitFor();
    await page.getByRole('button', { name: 'Editing', exact: true }).click(); await page.getByRole('menuitem', { name: 'Viewing', exact: true }).click();
    assert.equal(await toolbar.getByRole('button', { name: 'Bold', exact: true }).isDisabled(), true);
    const before = await xml(); await page.locator('.word-editor .layout-page').getByText('Changed section', { exact: true }).last().click(); await page.keyboard.type('Blocked'); await page.waitForTimeout(800); assert.equal(await xml(), before);
  });
  scenario('colour none and shortcut controls', async ({ page, tool, saved, start }) => {
    await start(true);
    for (const [shortcut, pattern] of [['b', /<w:b[ />]/], ['i', /<w:i[ />]/], ['u', /<w:u /], ['Shift+8', /<w:numPr>/], ['Shift+7', /<w:numPr>/], ['Shift+]', /w:left="720"/]]) {
      assert.match(await saved(() => page.keyboard.press(`${nativeModifier}+${shortcut}`)), pattern, shortcut); await saved(() => tool('Undo'));
    }
    await saved(() => page.keyboard.press(`${nativeModifier}+Shift+]`)); assert.doesNotMatch(await saved(() => page.keyboard.press(`${nativeModifier}+Shift+[`)), /w:left="720"/);
    await saved(() => page.keyboard.press(`${nativeModifier}+b`)); assert.doesNotMatch(await saved(() => page.keyboard.press(`${nativeModifier}+Backslash`)), /<w:b[ />]/);
    await page.keyboard.press(`${nativeModifier}+l`); await page.getByRole('textbox', { name: 'Link URL', exact: true }).waitFor(); await page.keyboard.press('Escape');
    await start(true); await tool('Text colour'); await saved(() => page.getByRole('button', { name: '#CC0000', exact: true }).click()); await tool('Text colour'); assert.doesNotMatch(await saved(() => page.getByRole('button', { name: 'Automatic', exact: true }).click()), /CC0000/);
    await tool('Highlight'); await saved(() => page.getByRole('button', { name: '#FFFF00', exact: true }).click()); await tool('Highlight'); assert.doesNotMatch(await saved(() => page.getByRole('button', { name: 'None', exact: true }).click()), /w:highlight/);
  });
  scenario('thirty fast undo redo and reopen', async ({ page, toolbar, tool, xml, saved, start, origin }) => {
    await start(true); for (let i = 0; i < 30; i++) await tool(i % 2 ? 'Italic' : 'Bold');
    const before = await saved(() => tool('Underline')); for (let i = 0; i < 30; i++) await page.keyboard.press(`${nativeModifier}+z`); for (let i = 0; i < 30; i++) await page.keyboard.press(`${nativeModifier}+Shift+z`);
    await page.waitForTimeout(1200); assert.equal(await xml(), before);
    await page.getByRole('button', { name: 'Files', exact: true }).first().click(); await page.goto(`${origin}/files/word`); await toolbar.waitFor(); assert.equal(await xml(), before);
  });
});
