import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { newLatex } from './support/latex-app.mjs';
test('native IME composition survives immediate save and quitting before compositionend', {timeout:120000}, async () => {
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try{
    await server.listen();const previous=process.env.BROWSER;process.env.BROWSER='chromium';
    try{browser=await harness.webkit.launch();}finally{if(previous===undefined)delete process.env.BROWSER;else process.env.BROWSER=previous;}
    const page=await browser.newPage({viewport:{width:1440,height:900}}),modules=[];page.on('request',request=>{if(request.url().includes('codemirror_view.js'))modules.push(request.url())});
    await newLatex(page,`http://localhost:${server.httpServer.address().port}`);
    await page.evaluate(async url=>{const {EditorView}=await import(url);window.imeView=EditorView.findFromDOM(document.querySelector('.cm-editor'));},modules[0]);
    const ime=await page.context().newCDPSession(page);
    await ime.send('Input.imeSetComposition',{text:'日本語',selectionStart:3,selectionEnd:3});
    assert.equal(await page.evaluate(()=>imeView.composing),true,'exercise a live native composition');
    await page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    let saved=await JSZip.loadAsync(await page.evaluate(()=>window.latexApp.content['latex-0']),{base64:true});assert.match(await saved.file('main.tex').async('string'),/日本語/);
    await page.locator('.cm-content').focus();
    await ime.send('Input.imeSetComposition',{text:'入力',selectionStart:2,selectionEnd:2});
    assert.equal(await page.evaluate(()=>imeView.composing),true);
    const visible=await page.locator('.cm-content').innerText();assert.match(visible,/入力/);
    await page.evaluate(async()=>{const {exclusiveWrite}=await import('/src/lib/write-lifecycle.ts');await exclusiveWrite(async()=>{}, {kind:'close'});});
    saved=await JSZip.loadAsync(await page.evaluate(()=>window.latexApp.content['latex-0']),{base64:true});assert.match(await saved.file('main.tex').async('string'),/入力/);
    assert.match(await page.locator('.cm-content').innerText(),/入力/);
  }finally{await browser?.close();await server.close();}
});
