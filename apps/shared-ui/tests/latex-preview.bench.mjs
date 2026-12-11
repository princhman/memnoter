// Requires a release browser_host example and installed test engine resources
// (MEMNOTER_LATEX_ENGINE/BUNDLE). Uses generated files and a temporary host only.
import {readFile,access,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import JSZip from 'jszip';
import assert from 'node:assert/strict';
import {browserHarness,installTestBridge} from './support/browser.mjs';
import {latexApp,leaveLatex} from './support/latex-app.mjs';
import {realLatexHost,installBinaryLatexBridge} from './support/latex-host.mjs';
import {createServer} from './support/latex-preview-server.mjs';
import {previewFixture} from './support/latex-preview-fixture.mjs';
import {installPreviewProfiler} from './support/latex-preview-profile.mjs';
import {proveColdTyping} from './support/latex-cold-typing.mjs';
import {proveReadingPosition} from './support/latex-scroll-proof.mjs';
import {proveExactExport} from './support/latex-export-proof.mjs';
import {proveErrorRecovery} from './support/latex-error-cycles.mjs';
import {proveMismatch} from './support/latex-mismatch-proof.mjs';
import {summarizePreview} from './support/latex-preview-summary.mjs';
const out=process.env.LATEX_RESULT_DIR??await mkdtemp(join(tmpdir(),'memnoter-latex-preview-'));await mkdir(out,{recursive:true});
if(!process.env.LATEX_PRODUCTION_DIR){process.env.LATEX_PRODUCTION_DIR=out+'/production';await import('./support/latex-preview-build.mjs');}
const webContents=()=>execFileSync('ps',['-axo','pid,rss,comm'],{encoding:'utf8'}).trim().split('\n').flatMap(line=>{const m=line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);return m&&m[3].includes('WebContent')&&m[3].includes('ms-playwright')?[{pid:+m[1],MiB:+m[2]/1024}]:[]});
const existingPids=new Set(webContents().map(process=>process.pid));
const server=await createServer(),host=await realLatexHost({binary:true,release:true});let browser;

try{
 await server.listen();browser=await browserHarness(import.meta.url).webkit.launch();
 for(const length of (process.env.LATEX_LENGTHS??'1,15,78,images30,beamer').split(',')){
 const fixture=await previewFixture(length),zip=new JSZip(),source=fixture.source+`% benchmark ${randomUUID()}`;
 zip.file('main.tex',source);for(const [name,bytes] of fixture.files)zip.file(name,bytes);zip.file('memnoter-latex.json',JSON.stringify({version:1,main:'main.tex'}));
 const base64=await zip.generateAsync({type:'base64'}),name=`${length}-page sample`;
 const state={records:[{id:'latex-0',moduleId:'module',moduleName:'Research',kind:'latex',name,size:base64.length,pageCount:null,createdAt:1,available:true,contentId:'v0'}],content:{'latex-0':base64},saves:0};
 const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.LATEX_DPR??1)});page.setDefaultTimeout(20000);
 page.on('pageerror',e=>console.log('PAGEERROR',e.stack));
 await page.addInitScript(`window.installTestBridge=${installTestBridge.toString()};localStorage.setItem('latex-app',${JSON.stringify(JSON.stringify(state))});window.latexHostUrl=${JSON.stringify(host.url)};(${latexApp.toString()})();(${installBinaryLatexBridge.toString()})(${JSON.stringify(host.url)});(${installPreviewProfiler.toString()})();`);
 await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/files?module=module`);
 await page.getByText(name,{exact:true}).last().evaluate(button=>button.addEventListener('click',()=>window.firstOpenStarted=performance.now(),{capture:true,once:true}));await page.getByText(name,{exact:true}).last().click();await page.locator('.cm-content').waitFor();
 let coldTyping;
 if(process.env.LATEX_COLD_TYPING){assert.equal(length,'1');coldTyping=await proveColdTyping(page,{marker:fixture.marker,offset:fixture.offset});}
 await page.waitForFunction(()=>pdfProfiles.some(m=>m.firstPaint)&&window.realCompileCount>0).catch(async e=>{console.log('DUMP',JSON.stringify(await page.evaluate(()=>({body:document.body.innerText,profiles:pdfProfiles,compile:window.lastRealCompile}))));throw e;});await page.waitForFunction(()=>compilerRequests.at(-1)?.finished&&pdfProfiles.at(-1)?.firstPaint);await page.waitForTimeout(500);
 assert.equal(await page.evaluate(()=>pdfProfiles.at(-1).numPages),fixture.pages);if(length==='78')assert.equal(source.split('\n').length,3000);
 const request=await page.evaluate(()=>compilerRequests.at(-1)),hash=value=>createHash('sha256').update(value).digest('hex');
 const cache=join(host.data,'projects',hash(request.projectId),`pdftex-${hash(request.mainFile)}`,'engine-cache');
 const warmStart=Date.now();let preamble='pending';
 while(Date.now()-warmStart<10000){
  try{await access(join(cache,'preamble.json'));preamble='ready';break;}catch{}
  try{await access(join(cache,'preamble.failed'));preamble='unavailable';break;}catch{}
  await new Promise(resolve=>setTimeout(resolve,20));
 }
 const warmWait=Date.now()-warmStart;console.log('PREAMBLE',length,preamble,warmWait);

 const ownedPids=new Set(webContents().filter(process=>!existingPids.has(process.pid)).map(process=>process.pid));
 console.log('OWNED_PIDS',JSON.stringify([...ownedPids]));
 console.log('OPEN',length,JSON.stringify(await page.evaluate(()=>({profiles:pdfProfiles,compile:lastRealCompile}))));
 await page.evaluate(async ({marker,offset})=>{const {EditorView}=await import('/assets/bench.js');window.CMView=EditorView;window.view=EditorView.findFromDOM(document.querySelector('.cm-editor'));const text=view.state.doc.toString(),pos=text.indexOf(marker)+offset;if(pos<offset)throw new Error('Edit marker absent');view.dispatch({selection:{anchor:pos}});view.focus();},{marker:fixture.marker,offset:fixture.offset});
 for(let run=0;run<Number(process.env.LATEX_RUNS??3);run++){
  const count=await page.evaluate(({prefix,run})=>{window.expectedPaintMarker=prefix+'a'.repeat(run+1);activeEdit={start:performance.now()};edits.push(activeEdit);tracking=true;return pdfProfiles.length;},{prefix:fixture.marker.slice(0,fixture.offset),run});await page.keyboard.press('a');
  await page.waitForFunction(count=>pdfProfiles.length>count&&pdfProfiles.slice(count).some(m=>m.firstPaint),count);
  await page.waitForFunction(()=>activeEdit.final&&pdfProfiles.at(-1)?.firstPaint);await page.waitForFunction(count=>pdfProfiles.slice(count).filter(m=>m.firstPaint).every(m=>m.markerCheck?.matches===true&&m.markerCheck.ink>0),count);await page.waitForTimeout(200);console.log('EDIT' ,length,JSON.stringify(await page.evaluate(count=>({edit:activeEdit,profiles:pdfProfiles.slice(count)}),count)));await page.evaluate(()=>{activeEdit=null;tracking=false;});
 }
 await page.evaluate(()=>{window.expectedPaintMarker=undefined;});
 let readingPosition;
 if(process.env.LATEX_SCROLL_PROOF)readingPosition=await proveReadingPosition(page);
 let errorRecovery;
 if(process.env.LATEX_ERROR_CYCLES)errorRecovery=await proveErrorRecovery(page,host.data);
 let exportProof;
 if(process.env.LATEX_EXPORT_PROOF)exportProof=await proveExactExport(page);
 let mismatch;
 if(process.env.LATEX_MISMATCH_PDF){mismatch=await proveMismatch(page,await readFile(process.env.LATEX_MISMATCH_PDF),Number(process.env.LATEX_MISMATCH_SCROLL??0));assert.equal(mismatch.injected,true);assert.ok(mismatch.disabled>0);assert.ok(mismatch.nextPreviews.every(p=>!p.instant));}

 const navigation=await page.evaluate(async()=>{
  const id=compilerRequests.at(-1).projectId,line=view.state.doc.lineAt(view.state.selection.main.head).number;
  const point=await __TAURI_INTERNALS__.invoke('latex_sync_forward',{id,file:'main.tex',line});
  if(!point)return {line,point};
  const [x,y,width,height]=point.rect;
  const source=await __TAURI_INTERNALS__.invoke('latex_sync_inverse',{id,page:point.page,x:x+Math.min(1,width/2),y:y+Math.min(1,height/2)});
  return {line,point,source};
 });
 assert.ok(navigation.point);assert.equal(navigation.source.file,'main.tex');
 if(Number(process.env.LATEX_TYPING_COUNT??300)>0){
  const count=await page.evaluate(()=>{
    frameGaps=[];typing=[];activeEdit=null;blankFrames=0;
    const canvas=document.querySelector('.pdf-page canvas'),context=canvas.getContext('2d'),pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
    let point;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>200&&(pixels[i]<180||pixels[i+1]<180||pixels[i+2]<180)){point={x:(i/4)%canvas.width,y:Math.floor(i/4/canvas.width)};break;}
    if(!point)throw new Error('Preview has no visible ink');
    window.typingScrollStart=document.querySelector(".pdf-viewport").scrollTop;
    window.inspectPreviewFrame=()=>{const current=document.querySelector('.pdf-page canvas');if(!current||current.width<=point.x||current.height<=point.y){blankFrames++;return;}const y=Math.max(0,point.y-12),height=Math.min(32,current.height-y),pixels=current.getContext('2d').getImageData(0,y,current.width,height).data;let ink=false;for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>200&&(pixels[i]<180||pixels[i+1]<180||pixels[i+2]<180)){ink=true;break;}if(!ink){const full=current.getContext('2d').getImageData(0,0,current.width,current.height).data;let anywhere=false;for(let i=0;i<full.length;i+=16)if(full[i+3]>200&&(full[i]<180||full[i+1]<180||full[i+2]<180)){anywhere=true;break;}if(!anywhere){blankFrames++;window.blankTimes??=[];blankTimes.push({at:performance.now(),width:current.width,height:current.height,html:current.parentElement.outerHTML.slice(0,700),lifecycle:compilerLifecycle.at(-1)});window.blankCanvas??=current.toDataURL('image/png');}else window.reflowFrames=(window.reflowFrames??0)+1;}};
    tracking=true;view.focus();return pdfProfiles.length;
  });
  for(let i=0;i<Number(process.env.LATEX_TYPING_COUNT??300);i++){await page.keyboard.press('b');await page.waitForTimeout(Number(process.env.LATEX_TYPING_INTERVAL_MS??8));}
  const during=await page.evaluate(count=>pdfProfiles.slice(count).filter(m=>m.firstDraw).length,count);
  const expected=await page.evaluate(()=>{view=CMView.findFromDOM(document.querySelector('.cm-editor'));return new TextEncoder().encode(view.state.doc.toString()).byteLength;});
  await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished&&pdfProfiles.at(-1)?.firstPaint,expected);
  await page.waitForTimeout(1500);
  await page.evaluate(during=>{tracking=false;window.typingProgress=during;window.typingScrollEnd=document.querySelector(".pdf-viewport").scrollTop;},during);
 }
 if(process.env.LATEX_SCROLL_ALL){await page.evaluate(async()=>{const scroll=document.querySelector('.pdf-viewport');for(let i=1;i<78;i++){scroll.scrollTop=i*(document.querySelector('.pdf-page').offsetHeight+16);scroll.dispatchEvent(new Event('scroll'));await new Promise(r=>setTimeout(r,30));}scroll.scrollTop=0;});await page.waitForTimeout(1000);}
 const memory=[];
 if(Number(process.env.LATEX_MEMORY_EDITS??0)>0){
  const sample=async edit=>{
   const processes=webContents().filter(process=>ownedPids.has(process.pid));
   const engines=execFileSync('ps',['-axo','pid,rss,comm'],{encoding:'utf8'}).trim().split('\n').flatMap(line=>{const m=line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);return m&&m[3].includes(host.data)&&m[3].endsWith('/phitex')?[{pid:+m[1],MiB:+m[2]/1024}]:[]});
   memory.push({edit,processes,engines,residentMiB:engines.reduce((sum,p)=>sum+p.MiB,0),...await page.evaluate(()=>({canvases:document.querySelectorAll('.pdf-page canvas').length,retainedDocuments:retainedProfileDocuments(),liveDocuments:pdfProfiles.filter(m=>!m.destroyed).length,callbacks:liveCallbackCount()}))});
   await writeFile(`${out}/${length}-memory.json`,JSON.stringify(memory,null,2));
   if(process.env.LATEX_HEAP&&(process.env.LATEX_HEAP==='1'&&edit===0||edit==='collected')){
    const delegate=page._connection.toImpl(page).delegate;
    const sessions=[['main',delegate._session],...[...delegate._workers._workerSessions.values()].map((session,index)=>[`worker-${index}`,session])];
    for(const [name,session] of sessions){try{await session.send('Heap.enable').catch(error=>{if(!error.message.includes('already enabled'))throw error;});const heap=await session.send('Heap.snapshot');await writeFile(`${out}/${length}-${edit}-${name}-heap.json`,JSON.stringify(heap));console.log('HEAP',edit,name,Object.keys(heap));}catch(error){console.log('HEAP_ERROR',name,error.message,Object.keys(delegate));}}
    for(const process of processes){try{await writeFile(`${out}/${length}-${edit}-${process.pid}-vmmap.txt`,execFileSync('/usr/bin/vmmap',['-summary',String(process.pid)],{encoding:'utf8'}));}catch(error){console.log('VMMAP_ERROR',error.message);}}
   }
  };
  await sample(0);
  for(let edit=1;edit<=Number(process.env.LATEX_MEMORY_EDITS);edit++){
   await page.evaluate(({marker,offset})=>{activeEdit=null;view=CMView.findFromDOM(document.querySelector('.cm-editor'));const prefix=marker.slice(0,offset),pos=view.state.doc.toString().indexOf(prefix)+offset;if(pos<offset)throw new Error('Memory edit marker absent');view.dispatch({selection:{anchor:pos}});view.focus();},{marker:fixture.marker,offset:fixture.offset});await page.keyboard.press('a');
   const expected=await page.evaluate(()=>{view=CMView.findFromDOM(document.querySelector('.cm-editor'));return new TextEncoder().encode(view.state.doc.toString()).byteLength;});
   await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished&&pdfProfiles.at(-1)?.firstPaint,expected).catch(async error=>{console.log('MEMORY_TIMEOUT',edit,expected,JSON.stringify(await page.evaluate(()=>({requests:compilerRequests.slice(-3),profiles:pdfProfiles.slice(-3),compile:lastRealCompile,body:document.body.innerText}))));throw error;});
   if(edit%10===0)await sample(edit);
  }
  await page.waitForTimeout(1500);await page.requestGC();if(process.env.LATEX_WORKER_GC==='1'){const impl=page._connection.toImpl(page);for(const session of impl.delegate._workers._workerSessions.values())await session.send('Heap.gc').catch(error=>console.log('Worker GC unavailable:',error.message));}await sample('collected');
 }
 await page.evaluate(async()=>{const {flushAll}=await import('/assets/bench.js');await flushAll();});
 const reopenCount=await page.evaluate(()=>{tracking=false;activeEdit=null;return pdfProfiles.length;});await leaveLatex(page);await page.getByText(name,{exact:true}).last().evaluate(button=>button.addEventListener('click',()=>window.reopenStarted=performance.now(),{capture:true,once:true}));await page.getByText(name,{exact:true}).last().click();await page.waitForFunction(count=>pdfProfiles.length>count&&pdfProfiles.at(-1)?.firstPaint,reopenCount);await page.waitForTimeout(500);
 console.log('REOPEN',length,JSON.stringify(await page.evaluate(()=>({...pdfProfiles.at(-1),reopen:pdfProfiles.at(-1).firstPaint-reopenStarted}))));
 const reopenDuration=await page.evaluate(()=>pdfProfiles.at(-1).firstPaint-reopenStarted);
 let reopenEdit;
 if(process.env.LATEX_REOPEN_EDIT==='1'){
  await page.evaluate(async({marker,offset})=>{const {EditorView}=await import('/assets/bench.js');window.view=EditorView.findFromDOM(document.querySelector('.cm-editor'));const pos=view.state.doc.toString().indexOf(marker.slice(0,offset))+offset;if(pos<offset)throw new Error('Reopen edit marker absent');view.dispatch({selection:{anchor:pos}});view.focus();window.expectedPaintMarker=marker.slice(0,offset)+'z';activeEdit={start:performance.now()};tracking=true;},{marker:fixture.marker,offset:fixture.offset});
  await page.keyboard.press('z');await page.waitForFunction(()=>activeEdit.final&&pdfProfiles.at(-1)?.firstPaint&&pdfProfiles.at(-1).markerCheck?.matches===true);await page.waitForTimeout(200);assert.ok(await page.evaluate(()=>!lastRealCompile.diagnostics.some(item=>item.severity==='error')),'Reopen edit must compile a valid PDF');
  const data=await page.evaluate(()=>({edits:[activeEdit],profiles:pdfProfiles,reopenStarted:Infinity,typing:[],frameGaps:[]}));reopenEdit=summarizePreview(data);
  assert.equal(reopenEdit.samples,1,'the first reopened edit needs its changed-page paint');
  await page.evaluate(()=>{activeEdit=null;tracking=false;window.expectedPaintMarker=undefined;});
  console.log('REOPEN_EDIT',length,JSON.stringify(reopenEdit));
 }
 const result=await page.evaluate(()=>({build:'production',backend:'release',firstOpen:pdfProfiles.find(m=>m.firstPaint).firstPaint-firstOpenStarted,reopenStarted,dpr:devicePixelRatio,blankFrames,blankTimes:window.blankTimes,compilerLifecycle,blankCanvas:window.blankCanvas,reflowFrames:window.reflowFrames,instantDisables,compilerRequests,typingProgress:window.typingProgress,typingScrollStart:window.typingScrollStart,typingScrollEnd:window.typingScrollEnd,reopen:pdfProfiles.at(-1).firstPaint-reopenStarted,profiles:pdfProfiles,edits,received,frameGaps,typing,compile:lastRealCompile,lines:view.state.doc.lines}));
 result.exportProof=exportProof;result.coldTyping=coldTyping;result.readingPosition=readingPosition;result.errorRecovery=errorRecovery;result.mismatch=mismatch;result.reopen=reopenDuration;result.reopenEdit=reopenEdit;result.navigation=navigation;result.preamble={state:preamble,warmWait};result.memory=memory;result.summary=summarizePreview(result);await writeFile(`${out}/${length}.json`,JSON.stringify(result,null,2));
 console.log('SUMMARY',length,JSON.stringify(result.summary));
 if(memory.length){assert.ok(memory.every(sample=>sample.engines.length===1),'every memory sample needs a resident engine');assert.equal(new Set(memory.flatMap(sample=>sample.engines.map(engine=>engine.pid))).size,1,'all 300 edits must reuse one resident');}
 assert.equal(result.summary.samples,Number(process.env.LATEX_RUNS??3),'every requested edit needs a changed-page paint receipt');
 assert.ok(Number.isFinite(result.firstOpen)&&Number.isFinite(result.reopen),'opening times must have real canvas paint receipts');
 if(result.summary.samples)assert.ok(Number.isFinite(result.summary.changed)&&Number.isFinite(result.summary.settled),'latency medians must be finite');
 if(process.env.MEMNOTER_LATEX_PHITEX==='1'){
  const warm=result.compilerLifecycle.find(call=>call.command==='latex_warm_project'&&call.at>=result.reopenStarted);
  assert.ok(warm&&warm.at>=result.reopenStarted+result.reopen,'a cached page must paint before resident warmup');
 }
 assert.equal(result.blankFrames,0,'the displayed preview must retain ink during typing');
 if(process.env.MEMNOTER_LATEX_PHITEX==='1'&&Number(process.env.LATEX_TYPING_COUNT??300)>0)assert.ok(result.typingProgress>0,'typing must keep making visible preview progress');
 if(process.env.LATEX_PERF_ASSERT==='1'){
  assert.ok(result.summary.bytesToPaint<(length==='15'?60:150),`visible paint ${result.summary.bytesToPaint} ms`);
  assert.ok(result.summary.reopen<300,`cached reopen ${result.summary.reopen} ms`);
  if(length==='15')assert.ok(result.summary.overhead<250,`own overhead ${result.summary.overhead} ms`);
  if(result.summary.typingSamples){assert.ok(result.summary.typingP95<=13,`typing p95 ${result.summary.typingP95} ms`);assert.ok(result.summary.maxFrameGap<=40,`frame gap ${result.summary.maxFrameGap} ms`);assert.ok(result.summary.visibleUpdatesWhileTyping>0);assert.equal(result.summary.blankFrames,0);}
 }
 await page.close();
 }
}finally{await browser?.close();await host.close();await server.close();if(process.env.LATEX_HOST_DATA===undefined&&process.env.LATEX_KEEP_HOST!=="1")await rm(host.data,{recursive:true,force:true});}
console.log('Results:',out);
