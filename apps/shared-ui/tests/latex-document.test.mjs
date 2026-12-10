import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mkdir } from 'node:fs/promises';
import { browserHarness } from './support/browser.mjs';
import { newLatex } from './support/latex-app.mjs';
import { blankProject, importProject, packProject, unpackProject } from '../src/lib/latex/archive.ts';
test('portable project import preserves assets, picks main and produces deterministic archives', async () => {
  const project = blankProject(); project.write('figures/image.png', new Uint8Array([1,2,3]));
  const one = await packProject(project);
  const opened = await unpackProject(one);
  assert.deepEqual(await packProject(opened), one);
  const zip = new JSZip(); zip.file('nested/main.tex', '\\documentclass{article}'); zip.file('a.tex', 'chapter'); zip.file('__MACOSX/junk', 'junk');
  const imported = await importProject([new File([await zip.generateAsync({type:'arraybuffer'})], 'article.zip')]);
  assert.equal(imported.mainFile, 'nested/main.tex'); assert.equal(imported.files.has('__MACOSX/junk'), false);
  const lone = await importProject([new File(['\\documentclass{article}'], 'paper.tex')]); assert.equal(lone.mainFile, 'paper.tex');
  const folder = [new File(['chapter'], 'chapter.tex'), new File(['\\documentclass{article}'], 'main.tex')];
  Object.defineProperty(folder[0], 'webkitRelativePath', {value:'article/chapter.tex'}); Object.defineProperty(folder[1], 'webkitRelativePath', {value:'article/main.tex'});
  assert.equal((await importProject(folder)).mainFile, 'article/main.tex');
  const invalid = new JSZip(); invalid.file('a.txt', 'no source');
  await assert.rejects(importProject([new File([await invalid.generateAsync({type:'arraybuffer'})], 'bad.zip')]), /no .tex/);
});
test('Files creates a LaTeX project; worker autosave, close and reload preserve source, assets and file undo', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\n\\section{Persistence}\n\\[ E = mc^2 \\]\n', {delay:35});
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    const firstSave = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.match(await firstSave.file('main.tex').async('string'), /Persistence/);
    await page.waitForFunction(() => window.latexApp.saves > 0);
    await page.getByRole('button', {name:'Project file actions',exact:true}).click(); await page.getByRole('menuitem', {name:'New file',exact:true}).click();
    await page.getByRole('dialog').getByRole('textbox').fill('chapter.tex'); await page.getByRole('button', {name:'Apply',exact:true}).click();
    await page.locator('.cm-content').click(); await page.keyboard.type('Chapter text', {delay:50});
    await page.getByRole('button', {name:'main.tex',exact:true}).click(); await page.getByRole('button', {name:'chapter.tex',exact:true}).click();
    await page.getByRole('button', {name:'Undo',exact:true}).click(); assert.doesNotMatch(await page.locator('.cm-content').innerText(), /Chapter text/);
    await page.getByRole('button', {name:'Redo',exact:true}).click(); assert.match(await page.locator('.cm-content').innerText(), /Chapter text/);
    await page.getByRole('button', {name:'main.tex',exact:true}).click();
    await page.locator('input[type=file]').setInputFiles({name:'figure.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jgZkAAAAASUVORK5CYII=','base64')});
    await page.getByRole('button', {name:'figure.png',exact:true}).waitFor();
    // Leave immediately after typing: detach must capture without waiting for autosave.
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Last instant edit');
    await page.getByRole('button', {name:'Back to notes',exact:true}).click();
    await page.waitForFunction(() => !document.querySelector('[data-latex-editor]'));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/latex-0`); await page.locator('.cm-content').waitFor();
    assert.match(await page.locator('.cm-content').innerText(), /Last instant edit/);
    const zip = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.match(await zip.file('main.tex').async('string'), /\\section\{Persistence\}/); assert.equal(await zip.file('chapter.tex').async('string'), 'Chapter text'); assert.ok(zip.file('figure.png'));
    await mkdir('/home/princhman/latex-proof',{recursive:true});
    await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 300);
    await page.screenshot({path:'/home/princhman/latex-proof/files-light.png'});
    await page.evaluate(() => { document.documentElement.classList.add('dark'); document.documentElement.style.colorScheme = 'dark'; }); await page.waitForTimeout(300); await page.screenshot({path:'/home/princhman/latex-proof/files-dark.png'});
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});
