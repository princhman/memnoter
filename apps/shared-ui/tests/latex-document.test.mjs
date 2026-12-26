import { newDocument } from './support/new-document.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { latexApp, newLatex, leaveLatex, projectAction, projectFilesAction } from './support/latex-app.mjs';
import { blankProject, importProject, packProject, unpackProject } from '../src/lib/latex/archive.ts';
test('LaTeX find and replace treats command backslashes literally', {timeout:60000}, async () => {
  const harness = browserHarness(import.meta.url);
  const server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});
  let browser;
  try {
    await server.listen();
    browser = await harness.webkit.launch();
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.keyboard.insertText('\\newcommand{one} \\newcommand{two}');
    await page.getByRole('button', {name:'Find and replace', exact:true}).click();
    const bar = page.locator('[data-latex-find]');
    await bar.getByLabel('Find', {exact:true}).fill('\\newcommand');
    await bar.getByLabel('Replace with').fill('\\textbf');
    await bar.getByRole('button', {name:'Replace all'}).click();
    assert.ok((await page.locator('.cm-content').innerText()).includes('\\textbf{one} \\textbf{two}'));
  } finally { await browser?.close(); await server.close(); }
});

test('package downloads preserve typing and an existing PDF, with progress only where needed', {timeout:60000}, async () => {
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(`(${latexApp.toString()})();
      window.pendingCompiles=[];
      const invoke=window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>{
        if(command==='latex_compile')await new Promise(release=>pendingCompiles.push({id:args.requestId,release}));
        return invoke(command,args,options);
      };`);
    await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
    await newDocument(page, 'New LaTeX document');
    await page.waitForFunction(()=>pendingCompiles.length===1);
    const progress=async index=>page.evaluate(index=>window.dispatchEvent(new CustomEvent('latex-host-progress',{detail:{requestId:pendingCompiles[index].id,phase:'support',bytes:1048576,total:2097152}})),index);
    await progress(0);
    await page.getByRole('status').filter({hasText:'Downloading package'}).waitFor();
    assert.match(await page.locator('.latex-preview').innerText(),/1.0 \/ 2.0 MB/);
    await page.keyboard.type('Typed during first download');
    assert.match(await page.locator('.cm-content').innerText(),/Typed during first download/);
    await page.evaluate(()=>pendingCompiles[0].release());
    await page.waitForFunction(()=>document.querySelector('.pdf-page canvas')?.width>300&&pendingCompiles.length===2);
    await page.evaluate(()=>window.displayedCanvas=document.querySelector('.pdf-page canvas'));
    await progress(1);
    const packageStatus=page.getByText('Downloading package',{exact:true});
    await packageStatus.waitFor();
    assert.doesNotMatch(await page.locator('.latex-preview').innerText(),/Downloading package/);
    await page.keyboard.type(' and during the next download');
    assert.match(await page.locator('.cm-content').innerText(),/and during the next download/);
    assert.equal(await page.evaluate(()=>displayedCanvas===document.querySelector('.pdf-page canvas')&&displayedCanvas.width>300),true);
    await page.evaluate(()=>pendingCompiles[1].release());
    await page.waitForFunction(()=>pendingCompiles.length===3);
    await page.evaluate(()=>pendingCompiles[2].release());
    await packageStatus.waitFor({state:'hidden'});
  } finally {await browser?.close();await server.close();}
});
test('PDF refreshes reuse bitmap surfaces while retaining ink, scroll and zoom', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), errors = [], modules = [];
    page.on('request', request => {if(request.url().includes('/pdfjs-dist.js'))modules.push(request.url());});
    page.on('pageerror', error => errors.push(error.message));
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.waitForFunction(() => document.querySelector('.pdf-page .textLayer span'));
    await page.getByRole('button',{name:'Zoom',exact:true}).click(); await page.getByRole('menuitem',{name:'150%',exact:true}).click();
    await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 800);
    await page.evaluate(() => {
      const viewport = document.querySelector('.latex-preview .pdf-viewport'); viewport.scrollTop = 150;
      window.pdfRefresh = {draws:0, surfaces:new Set(), blankFrames:0, running:true, scrollTop:viewport.scrollTop, width:document.querySelector('.pdf-page canvas').width};
      const canvas = document.querySelector('.pdf-page canvas'), context = canvas.getContext('2d');
      const pixels = context.getImageData(0,0,canvas.width,canvas.height).data;
      let point;
      for (let i=0;i<pixels.length;i+=4) if(pixels[i]<80 && pixels[i+1]<80 && pixels[i+2]<80 && pixels[i+3]===255) {point={x:(i/4)%canvas.width,y:Math.floor(i/4/canvas.width)};break;}
      if(!point) throw new Error('PDF has no rendered ink');
      const frame = () => { if(!pdfRefresh.running)return;const pixel=context.getImageData(point.x,point.y,1,1).data;if(pixel[3]!==255 || pixel[0]>180)pdfRefresh.blankFrames++;requestAnimationFrame(frame); };requestAnimationFrame(frame);
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(source,...args) {const result=draw.call(this,source,...args);if(this.canvas===canvas){pdfRefresh.draws++;pdfRefresh.surfaces.add(source);}return result;};
    });
    await page.evaluate(async url => {
      const {PagesMapper}=await import(url), mapper=PagesMapper.instance, add=mapper.addListener.bind(mapper);
      pdfRefresh.documents=[];mapper.addListener=listener=>{pdfRefresh.documents.push(new WeakRef(listener));add(listener);};
    }, modules[0]);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    for(let edit=0;edit<8;edit++) {
      const previous = await page.evaluate(() => pdfRefresh.documents.length);
      await page.keyboard.press('a');
      await page.waitForFunction(previous => pdfRefresh.documents.length > previous, previous);
    }
    await page.requestGC(); await page.waitForTimeout(1000); await page.requestGC();
    const result = await page.evaluate(() => {pdfRefresh.running=false;return {draws:pdfRefresh.draws,documents:pdfRefresh.documents.filter(ref=>ref.deref()).length,surfaces:pdfRefresh.surfaces.size,blankFrames:pdfRefresh.blankFrames,scroll:document.querySelector('.latex-preview .pdf-viewport').scrollTop-pdfRefresh.scrollTop,width:document.querySelector('.pdf-page canvas').width,expectedWidth:pdfRefresh.width};});
    assert.ok(result.documents<=3,`retired PDFs remain collectible across refreshes: ${result.documents} retained`);
    assert.ok(result.surfaces<=1,'refreshes retain at most one staging bitmap per visible page');
    assert.equal(result.draws,0,'unchanged page content retains the displayed bitmap');
    assert.equal(result.blankFrames,0,'the previous PDF stays painted until its replacement is ready');
    assert.equal(result.scroll,0);assert.equal(result.width,result.expectedWidth);assert.deepEqual(errors,[]);
  } finally {await browser?.close();await server.close();}
});
test('destroyed PDF documents release their global page-map listeners', {timeout:60000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), modules = [];
    page.on('request', request => {if(request.url().includes('/pdfjs-dist.js')) modules.push(request.url());});
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 300);
    const active = await page.evaluate(async url => {
      const {PagesMapper} = await import(url), {loadPdfBytes} = await import('/src/lib/pdf-loading.ts');
      const mapper = PagesMapper.instance, listeners = new Set(), add = mapper.addListener.bind(mapper), remove = mapper.removeListener.bind(mapper);
      mapper.addListener = listener => {listeners.add(listener);add(listener);};
      mapper.removeListener = listener => {listeners.delete(listener);remove(listener);};
      const bytes = new Uint8Array(await (await fetch('/tests/fixtures/latex/main.pdf')).arrayBuffer());
      try {
        for(let refresh=0;refresh<12;refresh++) {const task=loadPdfBytes(bytes);await (await task.promise).getPage(1);await task.destroy();}
        return listeners.size;
      } finally {mapper.addListener=add;mapper.removeListener=remove;}
    }, modules[0]);
    assert.equal(active,0,'a destroyed PDF must not remain rooted by the shared page mapper');
  } finally {await browser?.close();await server.close();}
});
test('closing during PDF validation retires documents before terminating their worker', {timeout:60000}, async () => {
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage();
    await newLatex(page,`http://localhost:${server.httpServer.address().port}`);
    await page.locator('.pdf-page .textLayer span').first().waitFor();
    const result=await page.evaluate(async()=>{
      const {InstantValidation}=await import('/src/lib/latex/instant-validation.ts');
      const bytes=new Uint8Array(await(await fetch('/tests/fixtures/latex/main.pdf')).arrayBuffer());
      const validation=new InstantValidation(),controller=new AbortController(),post=Worker.prototype.postMessage,terminate=Worker.prototype.terminate;
      let terminated=0;
      let started;const reading=new Promise(resolve=>started=resolve);
      Worker.prototype.postMessage=function(message,...rest){const result=post.call(this,message,...rest);if(message?.action==='GetTextContent')started();return result;};
      Worker.prototype.terminate=function(){terminated++;return terminate.call(this);};
      try {
        const pending=validation.matches(bytes,bytes,controller.signal).then(()=>true,()=>true);
        await Promise.race([reading,new Promise((_,reject)=>setTimeout(()=>reject(new Error('validation never read the PDF')),10000))]);
        controller.abort();validation.dispose();
        const settled=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve(false),2000))]);
        await new Promise(resolve=>setTimeout(resolve,0));
        return {settled,terminated};
      } finally {Worker.prototype.postMessage=post;Worker.prototype.terminate=terminate;validation.dispose();}
    });
    assert.equal(result.settled,true,'closing must finish pending document cleanup rather than strand worker acknowledgements');
    assert.equal(result.terminated,1,'closing must also release the validation worker');
  } finally {await browser?.close();await server.close();}
});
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
    await page.keyboard.type('Initial selected body', {delay:15});
    assert.doesNotMatch(await page.locator('.cm-content').innerText(), /Write your article here/);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\n\\section{Persistence}\n\\[ E = mc^2 \\]\n', {delay:35});
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    await projectAction(page, 'New file');
    await page.getByRole('dialog').getByRole('textbox').fill('spare.txt');
    await page.getByRole('button',{name:'Create',exact:true}).click();
    await projectFilesAction(page, 'main.tex');
    await projectFilesAction(page, 'Rename current file');
    await page.getByRole('dialog').getByRole('button',{name:'Rename',exact:true}).click();
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('After unchanged rename');
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    const firstSave = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.match(await firstSave.file('main.tex').async('string'), /After unchanged rename/);
    await page.waitForFunction(() => window.latexApp.saves > 0);
    await projectAction(page, 'New file');
    await page.getByRole('dialog').getByRole('textbox').fill('chapter.tex'); await page.getByRole('button', {name:'Create',exact:true}).click();
    await page.locator('.cm-content').click(); await page.keyboard.type('Chapter text', {delay:50});
    await projectFilesAction(page, 'main.tex'); await projectFilesAction(page, 'chapter.tex');
    await page.getByRole('button', {name:'Undo',exact:true}).click(); assert.doesNotMatch(await page.locator('.cm-content').innerText(), /Chapter text/);
    await page.getByRole('button', {name:'Redo',exact:true}).click(); assert.match(await page.locator('.cm-content').innerText(), /Chapter text/);
    await projectFilesAction(page, 'main.tex');
    await page.locator('input[type=file]').setInputFiles({name:'figure.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jgZkAAAAASUVORK5CYII=','base64')});
    await page.getByRole('button', {name:'Project files',exact:true}).click();
    await page.getByRole('menuitem', {name:'figure.png',exact:true}).waitFor();
    await page.getByRole('menu').press('Escape');
    await page.getByRole('menu').waitFor({state:'detached'});
    // Leave immediately after typing: detach must capture without waiting for autosave.
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Last instant edit');
    await leaveLatex(page);
    await page.waitForFunction(() => !document.querySelector('[data-latex-editor]'));
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/latex-0`); await page.locator('.cm-content').waitFor();
    assert.match(await page.locator('.cm-content').innerText(), /Last instant edit/);
    const zip = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.match(await zip.file('main.tex').async('string'), /\\section\{Persistence\}/); assert.equal(await zip.file('chapter.tex').async('string'), 'Chapter text'); assert.ok(zip.file('figure.png'));
    await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 300);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server.close(); }
});

test('failed save retains the draft across leaving, reopening and retry; quit and page lifecycle freeze and flush', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    const origin = `http://localhost:${server.httpServer.address().port}`;
    await newLatex(page, origin);
    await page.evaluate(() => { window.latexApp.failSaves = true; });
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Unsaved recovery draft');
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll().catch(() => {}); });
    await leaveLatex(page);
    await page.getByText('Untitled article',{exact:true}).last().click(); await page.locator('.cm-content').waitFor();
    assert.match(await page.locator('.cm-content').innerText(), /Unsaved recovery draft/);
    await page.evaluate(async () => { window.latexApp.failSaves = false; const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type(' Before quitting');
    await page.evaluate(() => { window.latexApp.holdSaves = true; import('/src/lib/write-lifecycle.ts').then(({exclusiveWrite}) => { window.quitting = exclusiveWrite(async () => {}).catch(() => {}); }); });
    await page.waitForFunction(() => window.latexApp.saveStarted);
    const before = await page.locator('.cm-content').innerText(); await page.keyboard.type(' Must not appear');
    assert.equal(await page.locator('.cm-content').innerText(), before);
    await page.evaluate(async () => { window.latexApp.holdSaves = false; window.releaseLatexSave(); await window.quitting; });
    await page.locator('.cm-content[contenteditable=true]').waitFor();
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type(' Lifecycle capture');
    const guarded = await page.evaluate(() => { const event = new Event('beforeunload',{cancelable:true}); window.dispatchEvent(event); return event.defaultPrevented; });
    assert.equal(guarded,true);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.match(await saved.file('main.tex').async('string'), /Lifecycle capture/);
  } finally { await browser?.close(); await server.close(); }
});
const sourceModules=new WeakMap();
function observeSource(page) { page.on('request',request=>{if(request.url().includes('codemirror_view.js'))sourceModules.set(page,request.url());}); }
async function sourceState(page) {
  return page.evaluate(async url=>{const {EditorView}=await import(url);const view=EditorView.findFromDOM(document.querySelector('.cm-editor'));return {text:view.state.doc.toString(),head:view.state.selection.main.head};},sourceModules.get(page));
}
test('typing through own saves survives every document-list receipt before, during and after acknowledgement', {timeout:120000}, async () => {
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
    observeSource(page);await newLatex(page,`http://localhost:${server.httpServer.address().port}`);
    await page.keyboard.type('Receipt matrix: ');
    const flush=()=>page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    await flush();
    await page.evaluate(()=>{
      window.retainedEditor=document.querySelector('.cm-content');window.receiptReads=[];
      const invoke=window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke=async(command,...args)=>{
        const result=await invoke(command,...args);
        if(command==='core'&&args[0]?.command==='read_document_content'&&window.holdReceiptReads)await new Promise(resolve=>receiptReads.push(resolve));
        return result;
      };
    });
    const {text:initial,head}=await sourceState(page);let typed='';
    const expected=()=>initial.slice(0,head)+typed+initial.slice(head);
    const type=async text=>{
      await page.keyboard.type(text,{delay:12});typed+=text;
      assert.equal((await sourceState(page)).text,expected(),'every keystroke must remain in the live source');
      assert.equal(await page.evaluate(()=>document.querySelector('.cm-content')===retainedEditor&&retainedEditor.isContentEditable&&retainedEditor.contains(document.activeElement)),true,'metadata must preserve editable ownership and focus');
    };
    for(const stage of ['before','in-flight','after-ack'])for(const receipt of ['stale','older','equal','newer']){
      await flush();
      if(stage==='in-flight'){
        await type(`[${stage}/${receipt}/start]`);
        await page.evaluate(()=>{latexApp.holdSaves=true;latexApp.saveStarted=false;window.pendingReceiptSave=import('/src/lib/write-lifecycle.ts').then(({flushAll})=>flushAll());});
        await page.waitForFunction(()=>latexApp.saveStarted);
      } else if(stage==='after-ack'){
        await type(`[${stage}/${receipt}/saved]`);await flush();
      }
      const readCount=await page.evaluate(()=>receiptReads.length);
      await page.evaluate(async({stage,receipt})=>{
        window.holdReceiptReads=true;
        const current=latexApp.records[0].contentId;
        latexApp.listReceipt=receipt==='equal'?current:receipt==='older'?'v0':`${receipt}-list-receipt`;
        latexApp.metadataName=`Metadata ${stage} ${receipt}`;
        const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      },{stage,receipt});
      if(stage!=='in-flight'&&receipt!=='equal')await page.waitForFunction(count=>receiptReads.length>count,readCount);
      await type(`[${stage}/${receipt}/typing]`);
      if(stage==='after-ack')await flush(); // A read that captured old bytes may complete after our next save.
      await page.evaluate(()=>{window.holdReceiptReads=false;for(const release of receiptReads)release();if(latexApp.holdSaves){latexApp.holdSaves=false;releaseLatexSave();}});
      if(stage==='in-flight')await page.evaluate(()=>pendingReceiptSave);
      await page.evaluate(async()=>{const {openDocumentSession}=await import('/src/lib/document-session.ts');await openDocumentSession(latexApp.records[0]).loading;});
      await type(`[${stage}/${receipt}/after-read]`);
      await flush();
      const stored=await JSZip.loadAsync(await page.evaluate(()=>JSON.parse(localStorage.getItem('latex-app')).content['latex-0']),{base64:true});
      assert.equal(await stored.file('main.tex').async('string'),expected(),'the accepted archive must contain every typed character');
    }
    await page.reload();await page.locator('.cm-content').waitFor();
    assert.equal((await sourceState(page)).text,expected(),'reopening from persisted ZIP must retain all stages');
  } finally {await browser?.close();await server.close();}
});
test('a remote change mid-typing preserves all local keystrokes in one conflicted ZIP and retains the remote original', {timeout:120000}, async () => {
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}}),origin=`http://localhost:${server.httpServer.address().port}`;
    observeSource(page);await newLatex(page,origin);await page.keyboard.type('Local beginning ');
    const {text:initial,head}=await sourceState(page);
    await page.evaluate(()=>{latexApp.holdSaves=true;window.pendingLocalSave=import('/src/lib/write-lifecycle.ts').then(({flushAll})=>flushAll());});
    await page.waitForFunction(()=>latexApp.saveStarted);
    const remote=blankProject();remote.write('main.tex','\\documentclass{article}\n\\begin{document}\nRemote text\n\\end{document}\n');
    const remoteBytes=Buffer.from(await packProject(remote)).toString('base64');
    await page.evaluate(async base64=>{
      latexApp.content['latex-0']=base64;latexApp.records[0].contentId='remote-revision';
      const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});
    },remoteBytes);
    const ending='typing during the remote conflict',expected=initial.slice(0,head)+ending+initial.slice(head);await page.keyboard.type(ending,{delay:20});
    assert.equal((await sourceState(page)).text,expected);
    await page.evaluate(async()=>{latexApp.holdSaves=false;releaseLatexSave();await pendingLocalSave;});
    await page.getByText('Your edits were kept in a conflicted copy',{exact:true}).waitFor();
    const state=await page.evaluate(()=>JSON.parse(localStorage.getItem('latex-app')));
    const copies=state.records.filter(record=>record.id!=='latex-0');assert.equal(copies.length,1);
    const copy=await JSZip.loadAsync(state.content[copies[0].id],{base64:true});
    assert.equal(await copy.file('main.tex').async('string'),expected);
    assert.equal(state.content['latex-0'],remoteBytes,'the remote original must not be overwritten');
    await page.goto(origin+'/files/'+copies[0].id);await page.locator('.cm-content').waitFor();
    assert.equal((await sourceState(page)).text,expected,'the conflict copy reopens every local keystroke');
  } finally {await browser?.close();await server.close();}
});
test('a delayed read of a deleted project cannot replace the recovered LaTeX draft or leave it downloading', {timeout:120000}, async()=>{
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}}),origin=`http://localhost:${server.httpServer.address().port}`;
    observeSource(page);await newLatex(page,origin);await page.keyboard.type('Recovery beginning ');
    await page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    const {text:initial,head}=await sourceState(page);
    await page.evaluate(async()=>{
      const {openDocumentSession}=await import('/src/lib/document-session.ts');window.recoveringSession=openDocumentSession(latexApp.records[0]);
      const invoke=window.__TAURI_INTERNALS__.invoke;let holdRead=true;
      window.__TAURI_INTERNALS__.invoke=async(command,args,...rest)=>{
        // Query delivery can lag behind recovery. Keep the old host mounted
        // until its old content response has drained; direct recovery listing
        // still sees that the original was deleted.
        if(command==='core'&&args.command==='list_documents'&&recoveringSession.record.id!=='latex-0')await new Promise(resolve=>window.releaseRecoveredList=resolve);
        const result=await invoke(command,args,...rest);
        if(command==='core'&&args.command==='read_document_content'&&holdRead){holdRead=false;await new Promise(resolve=>window.releaseDeletedRead=resolve);}
        return result;
      };
      window.deletedRead=recoveringSession.refresh({...latexApp.records[0],contentId:'remote-notification'});
    });
    await page.waitForFunction(()=>typeof releaseDeletedRead==='function');
    await page.evaluate(()=>{latexApp.deletedRecords={'latex-0':latexApp.records[0]};latexApp.records=[];});
    const ending='typing retained after the original was deleted',expected=initial.slice(0,head)+ending+initial.slice(head);
    await page.keyboard.type(ending,{delay:20});
    await page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    await page.waitForFunction(()=>recoveringSession.record.id!=='latex-0');
    await page.evaluate(async()=>{releaseDeletedRead();await deletedRead;});
    assert.equal((await sourceState(page)).text,expected);
    assert.deepEqual(await page.evaluate(()=>({error:recoveringSession.getSnapshot().error,downloading:recoveringSession.getSnapshot().downloading})),{error:null,downloading:false});
    const state=await page.evaluate(()=>JSON.parse(localStorage.getItem('latex-app'))),copy=state.records[0];
    const zip=await JSZip.loadAsync(state.content[copy.id],{base64:true});assert.equal(await zip.file('main.tex').async('string'),expected);
    await page.evaluate(()=>releaseRecoveredList());await page.goto(origin+'/files/'+copy.id);await page.locator('.cm-content').waitFor();
    assert.equal((await sourceState(page)).text,expected);
  }finally{await browser?.close();await server.close();}
});
test('typing from a loaded project after an unavailable remote notification uses the loaded receipt and preserves both ZIPs', {timeout:120000}, async()=>{
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try{
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
    observeSource(page);await newLatex(page,`http://localhost:${server.httpServer.address().port}`);await page.keyboard.type('Loaded project ');
    await page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    const {text:initial,head}=await sourceState(page),remote=blankProject();remote.write('main.tex','\\documentclass{article}\n\\begin{document}\nA genuine remote revision\n\\end{document}\n');
    const remoteBytes=Buffer.from(await packProject(remote)).toString('base64');
    await page.evaluate(async base64=>{
      latexApp.records[0].contentId='remote-downloading';latexApp.records[0].available=false;latexApp.content['latex-0']=base64;
      const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },remoteBytes);
    const ending='typing while remote download finishes',expected=initial.slice(0,head)+ending+initial.slice(head);
    await page.keyboard.type(ending,{delay:15});assert.equal((await sourceState(page)).text,expected);
    await page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    const state=await page.evaluate(()=>JSON.parse(localStorage.getItem('latex-app'))),copies=state.records.filter(record=>record.id!=='latex-0');
    assert.ok(state.content['latex-0']===remoteBytes,'an unread remote receipt must never authorize overwriting the remote bytes');assert.equal(copies.length,1);
    await page.getByText('Your edits were kept in a conflicted copy',{exact:true}).waitFor();
    const saved=await JSZip.loadAsync(state.content[copies[0].id],{base64:true});assert.equal(await saved.file('main.tex').async('string'),expected);
    // Download completion reaches the mounted controller through the list query.
    // Keep the remote unavailable until every local keystroke is durable.
    await page.evaluate(async()=>{latexApp.records[0].available=true;const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});});
    await page.waitForFunction(()=>document.querySelector('.cm-content')?.textContent.includes('A genuine remote revision'));
  }finally{await browser?.close();await server.close();}
});
test('a clean remote revision retires the old editable view before its replacement ZIP finishes opening', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), zipModules = [];
    page.on('request', request => { if (request.url().includes('/jszip.js')) zipModules.push(request.url()); });
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.evaluate(async zipUrl => {
      const {default:JSZip} = await import(zipUrl), load = JSZip.loadAsync;
      JSZip.loadAsync = async (...args) => { const archive = await load(...args); await new Promise(resolve => {window.releaseRemoteZip = resolve;}); return archive; };
      const {openDocumentSession} = await import('/src/lib/document-session.ts');
      const record = window.latexApp.records[0]; record.contentId = 'remote';
      window.remoteRefresh = openDocumentSession(record).refresh({...record});
    }, zipModules[0]);
    await page.waitForFunction(() => typeof window.releaseRemoteZip === 'function');
    assert.equal(await page.locator('.cm-content[contenteditable=true]').count(), 0);
    await page.evaluate(() => window.releaseRemoteZip()); await page.locator('.cm-content').waitFor();
  } finally { await browser?.close(); await server.close(); }
});
test('text files retain BOM, Latin-1 and CRLF bytes, including unedited project assets', async () => {
  const zip = new JSZip();
  const bom = Uint8Array.from([239,187,191,...new TextEncoder().encode('\\documentclass{article}\r\n')]);
  const latin = Uint8Array.from([67,97,102,233,13,10]);
  zip.file('memnoter-latex.json', JSON.stringify({version:1,main:'main.tex'})); zip.file('main.tex',bom); zip.file('chapter.tex',latin);
  const project = await unpackProject(await zip.generateAsync({type:'arraybuffer'}));
  assert.equal(project.read('chapter.tex'),'Café\r\n');
  project.write('chapter.tex', 'Café edited\r\n');
  const saved = await JSZip.loadAsync(await packProject(project));
  assert.deepEqual(await saved.file('main.tex').async('uint8array'),bom);
  assert.deepEqual(await saved.file('chapter.tex').async('uint8array'),Uint8Array.from([67,97,102,233,32,101,100,105,116,101,100,13,10]));
});
test('switching an untouched BOM/CRLF source and editing a Latin-1 source preserves their byte encodings through the editor', {timeout:120000}, async () => {
  const zip = new JSZip(), main = Uint8Array.from([239,187,191,...new TextEncoder().encode('\\documentclass{article}\r\n\\begin{document}\r\nMain text\r\n\\end{document}\r\n')]), latin = Uint8Array.from([67,97,102,233,13,10]);
  zip.file('memnoter-latex.json', JSON.stringify({version:1,main:'main.tex'})); zip.file('main.tex', main); zip.file('chapter.tex', latin);
  const bytes = [...new Uint8Array(await zip.generateAsync({type:'arraybuffer'}))];
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), origin = `http://localhost:${server.httpServer.address().port}`;
    await newLatex(page, origin);
    await page.evaluate(async bytes => { const {addDocumentBytes} = await import('/src/lib/documents.ts'); await addDocumentBytes({moduleId:'module',name:'Encodings.tex',bytes}); }, bytes);
    await page.goto(origin+'/files/latex-1'); await page.locator('.cm-content').waitFor();
    const originalArchive = await page.evaluate(() => window.latexApp.content['latex-1']);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Temporary edit'); await page.keyboard.press('ControlOrMeta+z');
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    assert.equal(await page.evaluate(() => window.latexApp.content['latex-1']), originalArchive, 'undo before saving retains the original archive bytes');
    await projectFilesAction(page, 'chapter.tex');
    assert.match(await page.locator('.cm-content').innerText(), /Café/);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('λ');
    assert.doesNotMatch(await page.locator('.cm-content').innerText(), /λ/);
    await page.getByText('This file uses Latin-1. Choose a character supported by Latin-1.', {exact:true}).waitFor();
    await page.keyboard.type('Edited');
    await projectFilesAction(page, 'main.tex');
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-1']), {base64:true});
    assert.deepEqual(await saved.file('main.tex').async('uint8array'),main);
    assert.deepEqual(await saved.file('chapter.tex').async('uint8array'),Uint8Array.from([...latin,...new TextEncoder().encode('Edited')]));
    const latinMain=Uint8Array.from('\\documentclass{article}\r\n\\usepackage[latin1]{inputenc}\r\n\\begin{document}\r\nCafé\r\n\\end{document}\r\n',char=>char.charCodeAt(0)),latinZip=new JSZip();
    latinZip.file('memnoter-latex.json',JSON.stringify({version:1,main:'main.tex'}));latinZip.file('main.tex',latinMain);
    await page.evaluate(async bytes=>{const {addDocumentBytes}=await import('/src/lib/documents.ts');await addDocumentBytes({moduleId:'module',name:'Latin1 main.tex',bytes});},[...new Uint8Array(await latinZip.generateAsync({type:'arraybuffer'}))]);
    await page.goto(origin+'/files/latex-2');await page.locator('.cm-content').waitFor();
    assert.match(await page.locator('.cm-content').innerText(),/Café/);
    const untouched=await page.evaluate(()=>window.latexApp.content['latex-2']);
    await leaveLatex(page);
    await page.waitForURL(url=>url.pathname==='/files');
    assert.equal(await page.evaluate(()=>window.latexApp.content['latex-2']),untouched,'opening and closing a Latin-1 main file leaves its archive unchanged');
    await page.getByRole('button',{name:/^Latin1 main/}).click();await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('% été');
    await page.evaluate(async()=>{const {flushAll}=await import('/src/lib/write-lifecycle.ts');await flushAll();});
    const latinSaved=await JSZip.loadAsync(await page.evaluate(()=>window.latexApp.content['latex-2']),{base64:true});
    assert.deepEqual(await latinSaved.file('main.tex').async('uint8array'),Uint8Array.from([...latinMain,...Array.from('% été',char=>char.charCodeAt(0))]));
  } finally { await browser?.close(); await server.close(); }
});

test('source navigation keeps the PDF destination visible at enlarged zoom', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 300);
    await page.getByRole('button',{name:'Zoom',exact:true}).click(); await page.getByRole('menuitem',{name:'150%',exact:true}).click();
    await page.waitForFunction(() => document.querySelector('.pdf-page')?.getBoundingClientRect().height > 1200);
    await page.evaluate(() => { window.latexApp.forwardPoint = {page:9,rect:[68,68,460,10]}; });
    await page.locator('.cm-activeLine').click({button:'right'}); await page.getByRole('button',{name:'Show in PDF',exact:true}).click();
    const highlight = page.locator('[data-pdf-page="9"] .ring-primary'); await highlight.waitFor();
    const mark = await highlight.boundingBox(), viewport = await page.locator('.latex-preview .pdf-viewport').boundingBox();
    assert.ok(mark.y >= viewport.y && mark.y + mark.height <= viewport.y + viewport.height, 'the requested source location is inside the PDF viewport');
    assert.ok(mark.x >= viewport.x && mark.x < viewport.x + viewport.width, 'the start of a wide source location stays visible');
    await page.waitForFunction(() => document.querySelector('[data-pdf-page="9"] canvas')?.width > 300);
  } finally { await browser?.close(); await server.close(); }
});

test('a size-refused archive retains its editable draft across leaving, reopening and removing the oversized asset', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    await page.route('https://packages.siglum.org/**', route => route.abort());
    await page.addInitScript(() => { Object.defineProperty(navigator,'platform',{value:'Win32'}); });
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    const original = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    const source = await original.file('main.tex').async('uint8array');
    const chooser = page.waitForEvent('filechooser'); await projectAction(page, 'Add images or files');
    await (await chooser).setFiles({name:'large.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(50*1024*1024-29-source.byteLength)});
    await page.getByRole('button', {name:'Project files',exact:true}).click();
    await page.getByRole('menuitem',{name:'large.bin',exact:true}).waitFor();
    await page.getByRole('menu').press('Escape');
    await page.getByRole('menu').waitFor({state:'detached'});
    const savedBeforeRemoval = await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); try { await flushAll(); return true; } catch { return false; } });
    assert.equal(savedBeforeRemoval, false, 'the storage size limit refuses this archive');
    await leaveLatex(page); await page.getByText('Untitled article',{exact:true}).last().click(); await page.locator('.cm-content').waitFor();
    await page.getByRole('button', {name:'Project files',exact:true}).click();
    await page.getByRole('menuitem',{name:'large.bin',exact:true}).waitFor();
    assert.equal(await page.getByRole('menuitem',{name:'large.bin',exact:true}).count(), 1, 'the size-refused draft is reopened rather than the last saved ZIP');
    await page.getByRole('menu').press('Escape');
    await page.getByRole('menu').waitFor({state:'detached'});
    await projectFilesAction(page, 'large.bin'); await projectFilesAction(page, 'Delete current file'); await page.getByRole('dialog').getByRole('button',{name:'Delete',exact:true}).click();
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.equal(saved.file('large.bin'),null); assert.deepEqual(await saved.file('main.tex').async('uint8array'),source);
    assert.ok(await page.evaluate(() => window.latexApp.saves > 0));
  } finally { await browser?.close(); await server.close(); }
});

test('Windows requests the verified WebAssembly compiler and keeps source editable after a failed download', {timeout:120000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    const requested = [];
    await page.route('https://packages.siglum.org/**', route => { requested.push(route.request().url()); return route.abort(); });
    await page.addInitScript(() => { Object.defineProperty(navigator,'platform',{value:'Win32'}); });
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.locator('.latex-preview').getByRole('button', {name:'Retry'}).waitFor();
    assert.ok(requested.some(url=>url.endsWith('/wasm/busytex.wasm')));
    assert.equal(await page.locator('.pdf-page canvas').count(),0);
    await page.keyboard.type('Source editing works here.');
    await page.evaluate(async () => { const {flushAll} = await import('/src/lib/write-lifecycle.ts'); await flushAll(); });
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.match(await saved.file('main.tex').async('string'),/Source editing works here/);
  } finally { await browser?.close(); await server.close(); }
});

test('an uncached project shows Compiling in the preview until its first PDF arrives', {timeout:60000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(latexApp);
    await page.addInitScript(() => {
      window.previewReads = [];
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, ...args) => {
        if (JSON.stringify(args).includes('latex-sample') || JSON.stringify(args).includes('latex-preview')) window.previewReads.push(command);
        if (command === 'latex_compile') await new Promise(resolve => { window.releaseCompile = resolve; });
        return invoke(command, ...args);
      };
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
    await newDocument(page, 'New LaTeX document');
    await page.waitForFunction(() => !!window.releaseCompile);
    assert.match(await page.getByRole('region',{name:'Compiled PDF'}).getByRole('status').innerText(), /Compiling/);
    await page.evaluate(() => releaseCompile());
    await page.waitForFunction(() => document.querySelector('.pdf-page canvas')?.width > 300);
    await page.evaluate(async () => {
      const { exclusiveWrite } = await import('/src/lib/write-lifecycle.ts');
      await exclusiveWrite(async () => {});
    });
    assert.deepEqual(await page.evaluate(() => window.previewReads), [], 'a transient PDF must not query the library for synthetic IDs');
    assert.equal(await page.getByRole('region',{name:'Compiled PDF'}).getByRole('status').count(), 0);
  } finally { await browser?.close(); await server.close(); }
});

test('an import claims its unique filename after reading without replacing intervening edits', {timeout:60000}, async () => {
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'}); let browser;
  try {
    await server.listen(); browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function() {
        if (this.name === 'chapter.tex') await new Promise(resolve => {window.releaseImport = resolve;});
        return read.call(this);
      };
    });
    await page.locator('input[type=file]').setInputFiles({name:'chapter.tex',mimeType:'text/plain',buffer:Buffer.from('Imported source')});
    await page.waitForFunction(() => !!window.releaseImport);
    await projectAction(page, 'New file');
    await page.getByRole('dialog').getByRole('textbox').fill('chapter.tex');await page.getByRole('button',{name:'Create',exact:true}).click();
    await page.locator('.cm-content').click();await page.keyboard.type('Created meanwhile');
    await page.evaluate(() => releaseImport());
    await page.getByRole('button', {name:'Project files',exact:true}).click();
    await page.getByRole('menuitem',{name:'chapter-1.tex',exact:true}).waitFor();
    await page.getByRole('menu').press('Escape');
    await page.getByRole('menu').waitFor({state:'detached'});
    await page.evaluate(async () => {const {flushAll} = await import('/src/lib/write-lifecycle.ts');await flushAll();});
    const saved = await JSZip.loadAsync(await page.evaluate(() => window.latexApp.content['latex-0']), {base64:true});
    assert.equal(await saved.file('chapter.tex').async('string'), 'Created meanwhile');
    assert.equal(await saved.file('chapter-1.tex').async('string'), 'Imported source');
  } finally {await browser?.close();await server.close();}
});

test('refresh work before the visible page paints stays bounded after visiting a long PDF', {timeout:120000}, async () => {
  const {textPdfBytes} = await import('./browser/pdf-text-selection-pdf.mjs');
  const harness = browserHarness(import.meta.url), server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  const receipts=[];
  const packet = pdf => {
    const json=new TextEncoder().encode(JSON.stringify({diagnostics:[],ms:1})), bytes=new Uint8Array(12+json.length+pdf.length), view=new DataView(bytes.buffer);
    view.setUint32(0,json.length,true);view.setUint32(4,pdf.length,true);bytes.set(json,12);bytes.set(pdf,12+json.length);return [...bytes];
  };
  try {
    await server.listen();browser=await harness.webkit.launch();
    for(const count of [15,78]){
      const page=await browser.newPage({viewport:{width:1440,height:900}});
      await page.addInitScript(({app,bytes})=>{
        (0,eval)(`(${app})()`);
        window.pdfTestPacket=bytes;window.pdfPaintReceipts=[];
        const invoke=window.__TAURI_INTERNALS__.invoke;
        window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>command==='latex_compile'?new Uint8Array(pdfTestPacket).buffer:invoke(command,args,options);
        const post=Worker.prototype.postMessage,documents=new Map();let current;
        Worker.prototype.postMessage=function(message,...args){
          if(message?.action==='GetPage'){
            current=documents.get(message.sourceName);
            if(!current){current={loaded:0,painted:false};documents.set(message.sourceName,current);}
            current.loaded++;
          }
          return post.call(this,message,...args);
        };
        const presented=()=>{if(current&&!current.painted){current.painted=true;pdfPaintReceipts.push(current.loaded);}};
        const replace=Element.prototype.replaceChildren;
        Element.prototype.replaceChildren=function(...nodes){const result=replace.apply(this,nodes);if(nodes[0] instanceof HTMLCanvasElement&&nodes[0].height>200&&this.closest('.pdf-page'))presented();return result;};
        const draw=CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage=function(...args){const result=draw.apply(this,args);if(this.canvas.closest('.pdf-page'))presented();return result;};
      },{app:latexApp.toString(),bytes:packet(textPdfBytes(count))});
      await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
      await newDocument(page, 'New LaTeX document');
      await page.waitForFunction(()=>document.querySelector('.pdf-page canvas')?.height>200);
      const viewport=page.locator('.latex-preview .pdf-viewport'),step=await page.locator('.pdf-page').first().evaluate(page=>page.offsetHeight+16);
      for(let number=2;number<=count;number++){
        await viewport.evaluate((element,step)=>{element.scrollTop+=step;},step);
        await page.waitForFunction(number=>document.querySelector(`[data-pdf-page="${number}"] canvas`)?.height>200,number);
      }
      await viewport.evaluate(element=>{element.scrollTop=0;});
      await page.waitForFunction(()=>document.querySelector('[data-pdf-page="1"] canvas')?.height>200);
      const before=await page.evaluate(()=>pdfPaintReceipts.length);
      await page.evaluate(bytes=>window.pdfTestPacket=bytes,packet(Buffer.from(textPdfBytes(count).toString().replaceAll('first line','other line'))));
      await page.locator('.cm-content').click();await page.keyboard.press('a');
      await page.waitForFunction(before=>pdfPaintReceipts.length>before,before);
      receipts.push(await page.evaluate(()=>pdfPaintReceipts.at(-1)));
      await page.close();
    }
    assert.ok(receipts.every(count=>count<=3),`loaded before first visible paint: ${receipts.join(', ')}`);
    assert.equal(receipts[1],receipts[0],'document length must not add work ahead of the visible page');
  } finally {await browser?.close();await server.close();}
});

test('scrolling during repeated 78-page refreshes presents the new visible pages without moving the viewport', {timeout:120000}, async () => {
  const {textPdfBytes} = await import('./browser/pdf-text-selection-pdf.mjs');
  const harness=browserHarness(import.meta.url),server=await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});let browser;
  try {
    await server.listen();browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(({app,pdf})=>{
      (0,eval)(`(${app})()`);
      window.refreshPdf=pdf;
      const invoke=window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>{
        if(command!=='latex_compile')return invoke(command,args,options);
        const json=new TextEncoder().encode(JSON.stringify({diagnostics:[],ms:1})),bytes=new Uint8Array(12+json.length+refreshPdf.length),header=new DataView(bytes.buffer);
        header.setUint32(0,json.length,true);header.setUint32(4,refreshPdf.length,true);bytes.set(json,12);bytes.set(refreshPdf,12+json.length);return bytes.buffer;
      };
      const post=Worker.prototype.postMessage;
      let heldDocument;
      Worker.prototype.postMessage=function(message,...args){
        if(window.holdNextPage&&message?.action==='GetDocRequest'){
          heldDocument=message.data.docId;
          window.holdNextPage=false;
        }
        if(heldDocument&&message?.action==='GetPage'&&message.sourceName===heldDocument){
          heldDocument=null;
          window.releasePage=()=>{window.releasePage=null;post.call(this,message,...args);};
          return;
        }
        return post.call(this,message,...args);
      };
    },{app:latexApp.toString(),pdf:[...textPdfBytes(78)]});
    await page.goto(`http://localhost:${server.httpServer.address().port}/files?module=module`);
    await newDocument(page, 'New LaTeX document');
    await page.waitForFunction(()=>document.querySelector('.pdf-page .textLayer')?.textContent.includes('first line'));
    await page.evaluate(()=>{
      window.scrollRefreshProof={running:true,blankFrames:0,frames:0,painted:new Set()};
      const inspect=()=>{
        if(!scrollRefreshProof.running)return;
        scrollRefreshProof.frames++;
        const viewport=document.querySelector('.pdf-viewport').getBoundingClientRect();
        for(const element of document.querySelectorAll('.pdf-page')){
          const bounds=element.getBoundingClientRect();if(bounds.bottom<=viewport.top||bounds.top>=viewport.bottom)continue;
          const canvas=element.querySelector('canvas'),id=element.dataset.pdfPage;let ink=false;
          if(canvas?.height>200){const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;for(let i=0;i<pixels.length;i+=16)if(pixels[i+3]>200&&pixels[i]<180){ink=true;break;}}
          if(ink)scrollRefreshProof.painted.add(id);
          else if(scrollRefreshProof.painted.has(id))scrollRefreshProof.blankFrames++;
        }
        requestAnimationFrame(inspect);
      };requestAnimationFrame(inspect);
    });
    const viewport=page.locator('.latex-preview .pdf-viewport'),step=await page.locator('.pdf-page').first().evaluate(element=>element.offsetHeight+16);
    for(let revision=0;revision<6;revision++){
      const marker=`edit${revision}`;
      await page.evaluate(pdf=>{window.refreshPdf=pdf;window.holdNextPage=true;},[...Buffer.from(textPdfBytes(78).toString().replaceAll('first',marker))]);
      await page.locator('.cm-content').click();await page.keyboard.press('a');
      await page.waitForFunction(()=>!!window.releasePage);
      const start=await viewport.evaluate(element=>element.scrollTop);
      await viewport.evaluate((element,step)=>{element.scrollTop+=step*10;},step);
      await page.waitForFunction(before=>document.querySelector('.pdf-viewport').scrollTop>=before+100,start);
      // Give the viewer's frame-scheduled scroll handler time to update the render window.
      await page.evaluate(async ()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        window.releasePage();
      });
      const before=await viewport.evaluate(async (element,step)=>{
        for(let scroll=0;scroll<4;scroll++){
          await new Promise(resolve=>requestAnimationFrame(resolve));
          element.scrollTop+=step/8;
        }
        return element.scrollTop;
      },step);
      await page.waitForFunction(marker=>{
        const viewport=document.querySelector('.pdf-viewport').getBoundingClientRect();
        return [...document.querySelectorAll('.pdf-page')].some(element=>{
          const bounds=element.getBoundingClientRect(),canvas=element.querySelector('canvas');
          return bounds.bottom>viewport.top&&bounds.top<viewport.bottom&&canvas?.height>200&&element.querySelector('.textLayer')?.textContent.includes(marker);
        });
      },marker,{timeout:15000});
      assert.ok(Math.abs(await viewport.evaluate(element=>element.scrollTop)-before)<1,'refresh must preserve the current scroll position');
    }
    const proof=await page.evaluate(()=>{scrollRefreshProof.running=false;return {frames:scrollRefreshProof.frames,blankFrames:scrollRefreshProof.blankFrames,pagesPainted:scrollRefreshProof.painted.size};});
    assert.equal(proof.blankFrames,0,'painted visible pages retain their ink throughout refresh');
    assert.ok(proof.pagesPainted>=6);console.log('78-page scroll refresh proof',JSON.stringify(proof));
  } finally {await browser?.close();await server.close();}
});
