import { newDocument } from './support/new-document.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {mkdtemp, mkdir, rm, cp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {browserHarness} from './support/browser.mjs';
import {latexApp, projectFilesAction} from './support/latex-app.mjs';
import {realLatexHost, installBinaryLatexBridge} from './support/latex-host.mjs';
import {previewFixture} from './support/latex-preview-fixture.mjs';

function packet(metadata) {
  const json=new TextEncoder().encode(JSON.stringify({ms:1,...metadata})),bytes=new Uint8Array(12+json.length);
  new DataView(bytes.buffer).setUint32(0,json.length,true);bytes.set(json,12);return [...bytes];
}
test('diagnostics show a settled command at the caret, group warnings separately and suppress first-pass warnings', {timeout:60000}, async()=>{
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(({app,first,settled})=>{
      (0,eval)(`(${app})()`);const invoke=window.__TAURI_INTERNALS__.invoke;let compiles=0;
      window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>{
        if(command!=='latex_compile')return invoke(command,args,options);
        if(++compiles>1)return new Uint8Array(settled);
        args.onPreview.onmessage(new Uint8Array(first));window.firstPassDelivered=true;
        await new Promise(resolve=>window.settleDiagnostics=resolve);
        return new Uint8Array(settled);
      };
    },{app:latexApp.toString(),first:packet({diagnostics:[{severity:'warning',file:'main.tex',line:8,message:'Citation `settles-next-pass` undefined'}]}),settled:packet({final_pass:true,diagnostics:[{severity:'warning',file:'main.tex',line:8,message:'Citation `unknown` undefined'},{severity:'info',file:'main.tex',line:8,message:'Overfull \\hbox'},{severity:'error',file:'main.tex',line:8,message:'Undefined command \\brokencommand'}]})});
    await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
    await newDocument(page, 'New LaTeX document');
    await page.waitForFunction(()=>window.firstPassDelivered);await page.keyboard.type('\\brokencommand',{delay:20});
    assert.equal(await page.getByRole('button',{name:/^\d+ (?:errors?|warnings?)$/}).count(),0,'a first pass must not advertise unresolved warnings');
    await page.evaluate(()=>settleDiagnostics());await page.getByRole('button',{name:'1 error',exact:true}).click();
    const menu=page.getByRole('menu');assert.match(await menu.innerText(),/^Errors\nUndefined command \\brokencommand/);
    assert.match(await menu.innerText(),/Warnings\nCitation `unknown` undefined/);assert.match(await menu.innerText(),/Overfull/);
    assert.equal(await menu.getByRole('group',{name:'Errors'}).getByRole('menuitem').count(),1);
    assert.equal(await menu.getByRole('group',{name:'Warnings'}).getByRole('menuitem').count(),2,'warnings remain actionable');
  } finally {await browser?.close();await server.close();}
});

// Opt in with the installed pinned toolchain. All host/compiler/browser data
// belongs to this test; the real notes database never opens.
test('real pdfTeX diagnostics in 15/78-page multi-file papers locate errors, navigate, settle warnings and recover', {skip:!process.env.MEMNOTER_LATEX_TREE,timeout:600000},async()=>{
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});
  const data=await mkdtemp(join(tmpdir(),'memnoter-latex-diagnostics-')),proof=process.env.LATEX_DIAGNOSTICS_PROOF;
  let host,browser;const receipts=[];
  try {
    if(process.env.LATEX_PHITEX_SEED)await cp(process.env.LATEX_PHITEX_SEED,join(data,'phitex-1.0.5'),{recursive:true});
    const previous=process.env.LATEX_HOST_DATA;process.env.LATEX_HOST_DATA=data;
    try{host=await realLatexHost({binary:true});}finally{if(previous===undefined)delete process.env.LATEX_HOST_DATA;else process.env.LATEX_HOST_DATA=previous;}
    await server.listen();browser=await harness.webkit.launch();
    for(const length of ['15','78']){
      console.log('NATIVE_PAPER',length);
      const fixture=await previewFixture(length),zip=new JSZip();zip.file('main.tex',fixture.source);for(const [name,bytes]of fixture.files)zip.file(name,bytes);
      const chapter='% Diagnostics chapter\n\\verb|{| and \\verb|$|\\par\n'+'% padding\n'.repeat(158)+'Diagnostic target.\n';
      zip.file('chapters/diagnostics.tex',chapter);
      const good=fixture.source.replace('\\end{document}','\\input{chapters/diagnostics}\n\\end{document}');zip.file('main.tex',good);
      zip.file('memnoter-latex.json',JSON.stringify({version:1,main:'main.tex'}));
      const base64=await zip.generateAsync({type:'base64'}),state={records:[{id:`paper-${length}`,moduleId:'module',moduleName:'Research',kind:'latex',name:`${length}-page research paper`,size:base64.length,pageCount:null,createdAt:1,available:true,contentId:'v0'}],content:{[`paper-${length}`]:base64},saves:0};
      const page=await browser.newPage({viewport:{width:1440,height:1000}}),modules=[];page.setDefaultTimeout(45000);
      page.on('request',request=>{if(request.url().includes('codemirror_view.js'))modules.push(request.url());});
      await page.addInitScript(({app,bridge,url,state})=>{
        localStorage.setItem('latex-app',JSON.stringify(state));(0,eval)(`(${app})()`);(0,eval)(`(${bridge})`)(url);
        const invoke=window.__TAURI_INTERNALS__.invoke;window.nativeDiagnostics=[];
        const receipt=value=>{const bytes=new Uint8Array(value),size=new DataView(bytes.buffer,bytes.byteOffset).getUint32(0,true),meta=JSON.parse(new TextDecoder().decode(bytes.subarray(12,12+size)));nativeDiagnostics.push({...meta,at:performance.now()});};
        window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>{
          if(command!=='latex_compile')return invoke(command,args,options);
          const callback=args.onPreview.onmessage;args.onPreview.onmessage=bytes=>{receipt(bytes);callback(bytes);};
          const result=await invoke(command,args,options);receipt(result);return result;
        };
      },{app:latexApp.toString(),bridge:installBinaryLatexBridge.toString(),url:host.url,state});
      await page.goto(`http://localhost:${server.httpServer.address().port}/files/paper-${length}`);await page.locator('.cm-content').waitFor();
      await page.waitForFunction(()=>window.realCompileCount>0);await page.waitForFunction(()=>document.querySelector('.pdf-page canvas')?.width>300);
      assert.equal(await page.locator('.pdf-page').count(),Number(length));
      await page.evaluate(async url=>{const {EditorView}=await import(url);window.CMView=EditorView;},modules[0]);
      const read=()=>page.evaluate(()=>{const view=CMView.findFromDOM(document.querySelector('.cm-editor'));return {text:view.state.doc.toString(),line:view.state.doc.lineAt(view.state.selection.main.head).number};});
      const replace=async source=>{
        await page.locator('.cm-content').focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.insertText(source);
        await page.waitForFunction(source=>CMView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString()===source,source);
      };
      const waitSettled=async count=>page.waitForFunction(count=>realCompileCount>count,count);
      await projectFilesAction(page, 'chapters/diagnostics.tex');
      await page.evaluate(()=>{const view=CMView.findFromDOM(document.querySelector('.cm-editor')),line=view.state.doc.line(161);view.dispatch({selection:{anchor:line.from,head:line.to}});view.focus();});
      await page.keyboard.type('\\brokencommand',{delay:35});
      await page.waitForFunction(()=>nativeDiagnostics.some(r=>r.diagnostics.some(d=>d.message==='Undefined command \\brokencommand')));
      await page.getByRole('button',{name:/^\d+ errors?$/}).waitFor();
      const latency=await page.evaluate(()=>performance.now()-nativeDiagnostics.findLast(r=>r.diagnostics.some(d=>d.severity==='error'))?.at);
      assert.ok(latency<1000,`error UI lagged the native receipt by ${latency}ms`);
      await page.getByRole('button',{name:/^\d+ errors?$/}).click();
      let item=page.getByRole('menuitem').filter({hasText:'Undefined command \\brokencommand'});await item.waitFor();
      assert.match(await item.innerText(),/chapters\/diagnostics.tex, line 161/);
      assert.doesNotMatch(await page.getByRole('menu').innerText(),/LaTeX could not complete/);
      await page.keyboard.press('Escape');await page.getByRole('menu').waitFor({state:'detached'});await projectFilesAction(page, 'main.tex');
      await page.getByRole('button',{name:/^\d+ errors?$/}).click();await page.getByRole('menuitem').filter({hasText:'Undefined command \\brokencommand'}).click();
      assert.equal((await read()).line,161);assert.match((await read()).text,/\\brokencommand/);
      receipts.push({length,kind:'undefined',line:161,latencyMs:Math.round(latency)});
      let count=await page.evaluate(()=>realCompileCount);await replace(chapter);await waitSettled(count);
      await page.getByRole('button',{name:/^\d+ errors?$/}).waitFor({state:'hidden'});
      for(const [kind,broken,match]of [
        ['brace',chapter.replace('Diagnostic target.','\\section{Unclosed'),/File ended while scanning|Paragraph ended before/],
        ['math',chapter.replace('Diagnostic target.','Unclosed $x+y'),/Missing \$ inserted/],
        ['environment',chapter.replace('Diagnostic target.','\\begin{quote}Unclosed environment'),/ended by/],
        ['missing file',chapter.replace('Diagnostic target.','\\input{missing-chapter}'),/missing-chapter/],
      ]){
        console.log('NATIVE_CASE',length,kind);count=await page.evaluate(()=>realCompileCount);await replace(broken);
        await page.getByRole('button',{name:/^\d+ errors?$/}).waitFor();await waitSettled(count);
        await page.getByRole('button',{name:/^\d+ errors?$/}).click();item=page.getByRole('menuitem').filter({hasText:match}).first();await item.waitFor();
        assert.match(await item.innerText(),/chapters\/diagnostics.tex, line 161/,`${length} pages ${kind}`);
        assert.doesNotMatch(await page.getByRole('menu').innerText(),/LaTeX could not complete/);
        await item.click();assert.equal((await read()).line,161);receipts.push({length,kind,line:161});
        count=await page.evaluate(()=>realCompileCount);await replace(chapter);await waitSettled(count);
        await page.getByRole('button',{name:/^\d+ errors?$/}).waitFor({state:'hidden'});
      }
      count=await page.evaluate(()=>realCompileCount);
      await replace(chapter.replace('Diagnostic target.','\\brokencommand \\cite{unknown} \\ref{unknown} \\hbox to 1pt{A deliberately overfull box}'));
      await waitSettled(count);await page.getByRole('button',{name:'1 error',exact:true}).click();
      const menu=page.getByRole('menu');assert.match(await menu.innerText(),/^Errors\nUndefined command/);assert.match(await menu.innerText(),/Warnings/);assert.match(await menu.innerText(),/Citation/);assert.match(await menu.innerText(),/Reference/);assert.match(await menu.innerText(),/Overfull/);
      if(proof&&length==='15'){
        await mkdir(proof,{recursive:true});
        for(const theme of ['light','dark']){await page.emulateMedia({colorScheme:theme});await page.waitForFunction(theme=>document.documentElement.classList.contains('dark')===(theme==='dark'),theme);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await page.screenshot({path:join(proof,`latex-errors-${theme}-phitex-${process.env.MEMNOTER_LATEX_PHITEX??'1'}.png`)});}
      }
      await menu.getByRole('menuitem').filter({hasText:'Citation'}).first().click();assert.equal((await read()).line,161);
      count=await page.evaluate(()=>realCompileCount);await replace(chapter.replace('Diagnostic target.','\\cite{unknown} \\ref{unknown} \\hbox to 1pt{A deliberately overfull box}'));await waitSettled(count);
      await page.getByRole('button',{name:'3 warnings',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:/^\d+ errors?$/}).count(),0,'fixing the command clears errors while warnings remain separate');
      count=await page.evaluate(()=>realCompileCount);await replace(chapter);await waitSettled(count);
      await page.getByRole('button',{name:/^\d+ errors?$/}).waitFor({state:'hidden'});await page.close();
    }
    console.log('DIAGNOSTIC_RECEIPTS',JSON.stringify(receipts));
    if(proof)await writeFile(join(proof,`receipts-phitex-${process.env.MEMNOTER_LATEX_PHITEX??'1'}.json`),JSON.stringify(receipts,null,2));
  } finally {await browser?.close();await host?.close();await server.close();await rm(data,{recursive:true,force:true});}
});
