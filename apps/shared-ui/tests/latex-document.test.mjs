import { newDocument } from './support/new-document.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { latexApp, newLatex, projectAction } from './support/latex-app.mjs';
import { blankProject, importProject, packProject, unpackProject } from '../src/lib/latex/archive.ts';

// One server for the whole file: every test still gets its own browser and
// storage, but the app's modules are compiled once.
const harness = browserHarness(import.meta.url);
let server;
test.before(async () => {
  server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});
  await server.listen();
});

test('LaTeX find and replace treats command backslashes literally', {timeout:60000}, async () => {
  let browser;
  try {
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
  } finally { await browser?.close(); }
});

test('package downloads preserve typing and an existing PDF, with progress only where needed', {timeout:60000}, async () => {
  let browser;
  try {
    browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally {await browser?.close();}
});
test('PDF refreshes reuse bitmap surfaces while retaining ink, scroll and zoom', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), errors = [], modules = [];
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
  } finally {await browser?.close();}
});
test('destroyed PDF documents release their global page-map listeners', {timeout:60000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), modules = [];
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
  } finally {await browser?.close();}
});
test('closing during PDF validation retires documents before terminating their worker', {timeout:60000}, async () => {
  let browser;
  try {
    browser=await harness.webkit.launch();const page=await browser.newPage();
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
  } finally {await browser?.close();}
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
test('source navigation keeps the PDF destination visible at enlarged zoom', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally { await browser?.close(); }
});

test('Windows requests the verified WebAssembly compiler and keeps source editable after a failed download', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally { await browser?.close(); }
});

test('an uncached project shows Compiling in the preview until its first PDF arrives', {timeout:60000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally { await browser?.close(); }
});

test('an import claims its unique filename after reading without replacing intervening edits', {timeout:60000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally {await browser?.close();}
});

test('refresh work before the visible page paints stays bounded after visiting a long PDF', {timeout:120000}, async () => {
  const {textPdfBytes} = await import('./browser/pdf-text-selection-pdf.mjs');
  let browser;
  const receipts=[];
  const packet = pdf => {
    const json=new TextEncoder().encode(JSON.stringify({diagnostics:[],ms:1})), bytes=new Uint8Array(12+json.length+pdf.length), view=new DataView(bytes.buffer);
    view.setUint32(0,json.length,true);view.setUint32(4,pdf.length,true);bytes.set(json,12);bytes.set(pdf,12+json.length);return [...bytes];
  };
  try {
    browser=await harness.webkit.launch();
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
  } finally {await browser?.close();}
});

test('scrolling during repeated 78-page refreshes presents the new visible pages without moving the viewport', {timeout:120000}, async () => {
  const {textPdfBytes} = await import('./browser/pdf-text-selection-pdf.mjs');
  let browser;
  try {
    browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally {await browser?.close();}
});
