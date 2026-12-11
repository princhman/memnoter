import {cpus,loadavg,release} from 'node:os';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,writeFile,stat,mkdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {resolve,dirname,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(join(process.cwd(),'package.json'));
const {webkit,chromium}=require('playwright');
async function takeSharedLock(){
 if(!process.env.SHARED_LOCK)return async()=>{};
 return new Promise((resolve,reject)=>{
  const child=spawn('flock',['-w','120',process.env.SHARED_LOCK,process.execPath,'-e',`process.stdout.write('locked\\n');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`],{stdio:['pipe','pipe','inherit']});
  let opened=false;child.on('error',reject);child.once('exit',code=>{if(!opened)reject(Error('Shared lock failed: '+code));});
  child.stdout.once('data',()=>{opened=true;resolve(async()=>{const done=new Promise(r=>child.once('exit',r));child.stdin.end();await done;});});
 });
}
const root=process.env.BENCH_KIT??dirname(fileURLToPath(import.meta.url));
const count=Number(process.env.RUNS??5), only=process.env.DECK;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function movePointer(page,x,y,dx,dy){await page.mouse.move(x,y);await page.mouse.down();for(let i=1;i<=40;i++){await page.mouse.move(x+dx*i/40,y+dy*i/40);await pause(16);}await page.mouse.up();}
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.png':'image/png'};
let activeDist='dist';
const server=createServer(async(req,res)=>{try{
 const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 if(path.startsWith('/deck/')) {const bytes=await readFile(join(root,'decks',path.split('/').pop())); res.setHeader('Content-Type','text/plain');res.end(bytes.toString('base64'));return;}
 let file=resolve(root,activeDist,'.'+path); if(!file.startsWith(resolve(root,activeDist)+'/')) file=join(root,activeDist,'index.html');
 try{if(!(await stat(file)).isFile()) throw Error();}catch{file=join(root,activeDist,'index.html');}
 res.setHeader('Content-Type',mime[extname(file)]??'application/octet-stream');
 createReadStream(file).pipe(res);
}catch(e){res.statusCode=500;res.end(String(e));}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
let heldLock=await takeSharedLock();
const browser=await (process.env.BROWSER==='chromium'?chromium:webkit).launch();
await heldLock();heldLock=null;
const results=[],failures=[];
const percentile=(a,p)=>{const s=[...a].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.ceil(s.length*p)-1)]??null;};
async function init(page,deck){
 await page.route('https://api.github.com/**',r=>r.fulfill({status:404,body:'{}'}));
 await page.addInitScript(({deck,phases})=>{
  window.__MEMNOTER_TEST__=true;let cb=0;
  const record={id:'deck',moduleId:'module',moduleName:'Notes',name:'Lecture.pptx',kind:'pptx',size:0,pageCount:null,createdAt:0,available:true,contentId:'v1'};
  const state=window.fixture={record,saves:[],imported:false,base64:null};
  const invoke=async(command,args)=>{
   if(command==='core')return invoke(args.command,args.args);
   if(command.startsWith('plugin:'))return 1;
   if(command==='modules')return [{id:'module',name:'Notes'}];
   if(command==='get_content')return {state:[],updates:[],files:[]};
   if(command==='list_documents')return state.imported?[{...record}]:[];
   if(command==='pick_documents'){state.imported=true;return [{Ok:{kind:'document',document:{...record}}}];}
   if(command==='read_document_content'){state.base64??=await(await fetch('/deck/'+deck+'.pptx')).text();return {contentId:record.contentId,base64:state.base64};}
   if(command==='save_document_content'){
    if(args.expectedContentId!==record.contentId)throw Error('STALE_DOCUMENT_CONTENT');
    state.base64=args.bytesBase64; record.contentId='save-'+(state.saves.length+1); state.saves.push({at:performance.now(),length:state.base64.length});return {...record};
   }
   if(command==='publish_document')return {...record};
   return [];
  };
  window.__TAURI_INTERNALS__={transformCallback:()=>++cb,unregisterCallback(){},metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},convertFileSrc:p=>p,invoke};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.bench={lastRailWheel:null,lastRailScroll:null,thumbnails:[],bitmaps:[],frames:[],keys:[],clicks:[],workers:[],metafiles:[],phases:[],firstSlide:null};
  new PerformanceObserver(list=>{for(const entry of list.getEntries())if(entry.name.startsWith('pptx:thumbnail:'))window.bench.thumbnails.push({name:entry.name,at:entry.startTime,detail:entry.detail});}).observe({entryTypes:['mark']});
  let firstQueued=false;
  new MutationObserver(()=>{if(firstQueued||!document.querySelector('.presentation-canvas .pptx-surface__slide text'))return;firstQueued=true;const dom=performance.now();requestAnimationFrame(()=>setTimeout(()=>window.bench.firstSlide={dom,paint:performance.now()},0));}).observe(document,{childList:true,subtree:true});
  if(phases){for(const [object,name]of [[DOMParser.prototype,'parseFromString'],[HTMLCanvasElement.prototype,'toDataURL']]){const original=object[name];object[name]=function(...args){const start=performance.now();try{return original.apply(this,args)}finally{const end=performance.now();if(end-start>5)window.bench.phases.push({name,start,end});}}}}
  const WorkerClass=window.Worker;window.Worker=class extends WorkerClass {postMessage(message,...rest){if(message?.mime&&message?.width){const receipt={id:message.id,start:performance.now(),end:null,width:message.width,height:message.height};window.bench.bitmaps.push(receipt);const done=e=>{if(e.data.id!==message.id)return;receipt.end=performance.now();this.removeEventListener('message',done);};this.addEventListener('message',done);}if(message?.entries){const receipt={start:performance.now(),end:null,entries:message.entries.length};window.bench.workers.push(receipt);this.addEventListener('message',()=>receipt.end=performance.now(),{once:true});}if(message?.type==='convert'){const receipt={id:message.id,start:performance.now(),end:null,ok:false};window.bench.metafiles.push(receipt);const done=e=>{if(e.data.id!==message.id)return;receipt.end=performance.now();receipt.ok=e.data.ok&&!!e.data.png;this.removeEventListener('message',done);};this.addEventListener('message',done);}return super.postMessage(message,...rest);}};let last=performance.now();
  const frame=t=>{window.bench.frames.push({at:t,gap:t-last});last=t;requestAnimationFrame(frame);};requestAnimationFrame(frame);
  document.addEventListener('wheel',e=>{if(e.target instanceof Element&&e.target.closest('.presentation-slide-list'))window.bench.lastRailWheel=performance.now();},{capture:true,passive:true});
  document.addEventListener('scroll',e=>{if(e.target instanceof Element&&e.target.matches('.presentation-slide-list'))window.bench.lastRailScroll=performance.now();},{capture:true,passive:true});
  document.addEventListener('keydown',e=>{const start=performance.now();requestAnimationFrame(()=>setTimeout(()=>window.bench.keys.push({key:e.key,at:start,ms:performance.now()-start}),0));},true);
  document.addEventListener('click',()=>window.bench.clicks.push(performance.now()),true);
 },{deck,phases:process.env.PHASE_PROFILE==='1'});
}
const painted=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0))));
async function timed(page,name,action,verify){
 const start=await page.evaluate(()=>performance.now());await action();if(verify)await verify();await painted(page);
 return page.evaluate(({start,name})=>{const end=performance.now(),frames=window.bench.frames.filter(f=>f.at>=start&&f.at<=end).map(f=>f.gap);return {name,start,end,ms:end-start,gap:Math.max(0,...frames)};},{start,name});
}
async function railReceipt(page,name,strict=true){
 // Scroll timing ends before this receipt. Wait for actual pictures after scroll quiet, outside the timed wheel burst.
 await page.waitForFunction(()=>{const rail=document.querySelector('.presentation-slide-list');if(!rail)return false;const box=rail.getBoundingClientRect();return [...rail.querySelectorAll('.presentation-thumbnail')].filter(n=>{const r=n.getBoundingClientRect();return r.top>=box.top&&r.bottom<=box.bottom&&r.height>20;}).every(n=>(n.querySelector('svg')||n.querySelector('img')?.complete)&&!n.querySelector('[data-pptx-picture-pending], [fill="#e8e8e8"][stroke="#b0b0b0"]'));});
 const domAt=await page.evaluate(()=>performance.now());
 const decodedAt=await page.evaluate(async()=>{
   const rail=document.querySelector('.presentation-slide-list'),box=rail.getBoundingClientRect();
   const thumbs=[...rail.querySelectorAll('.presentation-thumbnail')].filter(n=>{const r=n.getBoundingClientRect();return r.top>=box.top&&r.bottom<=box.bottom&&r.height>20;});
   await Promise.all(thumbs.flatMap(n=>[...n.querySelectorAll('img')].map(image=>image.decode())));
   const urls=[...new Set(thumbs.flatMap(n=>[...n.querySelectorAll('image')].map(image=>image.getAttribute('href')).filter(Boolean)))];
   await Promise.all(urls.map(async url=>{const image=new Image();image.src=url;await image.decode();}));return performance.now();
 });
 await painted(page);
 const fill=await page.evaluate(()=>({at:performance.now(),lastWheel:window.bench.lastRailWheel,lastScroll:window.bench.lastRailScroll,ms:window.bench.lastRailWheel===null?null:performance.now()-Math.max(window.bench.lastRailWheel,window.bench.lastRailScroll??0)}));
 const rail=page.locator('.presentation-rail');
 const boxes=await rail.evaluate(el=>{const outer=el.getBoundingClientRect();return {outer:outer.toJSON(),thumbs:[...el.querySelectorAll('.presentation-thumbnail')].map(n=>({slide:n.closest('button').getAttribute('aria-label'),text:n.textContent,rect:n.getBoundingClientRect().toJSON()})).filter(n=>n.rect.top>=outer.top&&n.rect.bottom<=outer.bottom&&n.rect.height>20)};});
 await mkdir(join(root,'rail'),{recursive:true});const file='rail/'+name+'.png';const png=await rail.screenshot({path:join(root,file)});
 const pixels=await page.evaluate(async({base64,boxes})=>{const image=await createImageBitmap(await(await fetch('data:image/png;base64,'+base64)).blob());const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();const scale=canvas.width/boxes.outer.width;return boxes.thumbs.map(n=>{const x=Math.round((n.rect.x-boxes.outer.x+4)*scale),y=Math.round((n.rect.y-boxes.outer.y+4)*scale),w=Math.max(1,Math.floor((n.rect.width-8)*scale)),h=Math.max(1,Math.floor((n.rect.height-8)*scale));const data=ctx.getImageData(x,y,w,h).data;let ink=0;for(let i=0;i<data.length;i+=4)if(data[i]+data[i+1]+data[i+2]<650&&data[i+3]>0)ink++;return {slide:n.slide,textLength:n.text.length,ink};});},{base64:png.toString('base64'),boxes});
 if(!pixels.length||pixels.some(p=>p.ink<5)){const diagnostic=await rail.evaluate(el=>[...el.querySelectorAll('.presentation-thumbnail')].filter(n=>n.getBoundingClientRect().top>=el.getBoundingClientRect().top).map(n=>({slide:n.closest('button').getAttribute('aria-label'),svg:n.innerHTML,text:[...n.querySelectorAll('text')].slice(0,3).map(t=>({text:t.textContent,box:t.getBoundingClientRect().toJSON(),fill:getComputedStyle(t).fill,font:getComputedStyle(t).fontFamily}))})));await writeFile(join(root,'rail',name+'.json'),JSON.stringify(diagnostic,null,2));if(strict)throw Error('Blank rail thumbnail pixels '+JSON.stringify(pixels));}
 return {file,pixels,fill:{...fill,domAt,decodedAt},pass:pixels.length>0&&pixels.every(p=>p.ink>=5)};
}
async function selectSlide(page,n){await page.getByRole('button',{name:`Slide ${n}`,exact:true}).click();await page.waitForFunction(n=>document.querySelector(`button[aria-label="Slide ${n}"]`)?.getAttribute('aria-current')==='true',n);await painted(page);}
async function typeText(page,slide,which,name){
 await selectSlide(page,slide);
 const texts=page.locator('.presentation-canvas svg text');
 const candidates=await texts.evaluateAll(nodes=>nodes.map((n,i)=>({i,t:n.textContent,b:n.getBoundingClientRect().toJSON()})).filter(n=>n.b.width>10&&n.b.height>5));
 const chosen=which==='long'?[...candidates].sort((a,b)=>b.t.length-a.t.length)[0]:candidates[0];
 if(!chosen)throw Error('No text target '+name);
 const b=chosen.b;await page.mouse.dblclick(b.x+Math.min(20,b.width/2),b.y+b.height/2);await page.keyboard.press('Home');
 const before=await page.locator('.presentation-canvas').textContent();
 const saveCount=await page.evaluate(()=>window.fixture.saves.length);
 const run=await timed(page,name,async()=>{for(let i=0;i<60;i++)await page.keyboard.type('x',{delay:45});});
 const after=await page.locator('.presentation-canvas').textContent();
 if((after.match(/x/g)||[]).length-(before.match(/x/g)||[]).length<60)throw Error('60 real text edits not observed: '+name);
 run.keys=await page.evaluate(({start,end})=>window.bench.keys.filter(k=>k.key==='x'&&k.at>=start&&k.at<=end).map(k=>k.ms),run);
 // The real serializer defers while input is active. Start another burst as
 // soon as its worker receives the idle save, without faking session flushes.
 const saveStart=await page.evaluate(()=>performance.now());
 const workerCount=await page.evaluate(()=>window.bench.workers.length);
 await page.waitForFunction(n=>window.bench.workers.length>n,workerCount,{polling:5,timeout:30000});
 await page.keyboard.type('save overlap',{delay:45});
 await page.waitForFunction(n=>window.fixture.saves.length>n,saveCount,{timeout:30000});
 run.save=await page.evaluate(({start})=>({elapsed:performance.now()-start,count:window.fixture.saves.length,gap:Math.max(0,...window.bench.frames.filter(f=>f.at>=start).map(f=>f.gap)),workers:window.bench.workers.filter(w=>w.start>=start),keys:window.bench.keys.filter(k=>k.at>=start)}),{start:saveStart});
 await page.keyboard.press('Escape');
 return run;
}
try{
 for(const deck of ['54','100','200mb'].filter(d=>!only||d===only))for(let run=deck==='200mb'?0:-1;run<(deck==='200mb'?1:count);run++)for(const variant of process.env.COMPARE&&deck!=='200mb'?['before','after']:['current']){
  activeDist=variant==='before'?'dist-before':process.env.AFTER_DIST??'dist';
  heldLock=await takeSharedLock();
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);const wasm=[];if(process.env.CHECK_OPEN)page.on('response',async r=>{if(r.url().includes('.wasm')){const b=await r.body();wasm.push({url:r.url(),status:r.status(),type:r.headers()['content-type'],bytes:b.length,magic:[...b.subarray(0,4)]});}});const errors=[];let railProof;page.on('pageerror',e=>errors.push(e.message));await init(page,deck);
  let profile;let measurements=[];
  if(process.env.PROFILE==='1'&&process.env.BROWSER==='chromium'){profile=await page.context().newCDPSession(page);await profile.send('Performance.enable');await profile.send('Profiler.enable');await profile.send('Profiler.start');}
  try{
   await page.goto(origin+'/files?module=module');await page.getByRole('button',{name:'Add file',exact:true}).click();
   const open=await timed(page,'open',()=>page.getByRole('link',{name:/Lecture/}).click(),()=>page.locator('.presentation-canvas .pptx-surface__slide text').first().waitFor());
   open.observedMs=await page.evaluate(end=>end-window.bench.clicks.at(-1),open.end);
   await page.waitForFunction(()=>window.bench.firstSlide!==null);
   const openingReceipt=await page.evaluate(()=>window.bench.firstSlide);
   open.start=await page.evaluate(()=>window.bench.clicks.at(-1));
   open.ms=await page.evaluate(paint=>paint-window.bench.clicks.at(-1),openingReceipt.paint);open.end=openingReceipt.paint;open.receipt=openingReceipt;
   open.gap=await page.evaluate(({start,end})=>Math.max(0,...window.bench.frames.filter(f=>f.at>=start&&f.at<=end).map(f=>f.gap)),open);
   await page.waitForFunction(()=>!document.querySelector('button[aria-label="Text box"]')?.disabled);
   if(await page.locator('.presentation-slide').count()!==(deck==='54'?54:100))throw Error('Wrong slide count');
   measurements=[open];
   if(deck!=='200mb'&&!process.env.CHECK_OPEN){
    if(!process.env.RAIL_ONLY){measurements.push(await typeText(page,1,'title','title'));
    measurements.push(await typeText(page,12,'long','bullets'));
    await selectSlide(page,41);
    // Drag a real text shape on this picture-heavy slide from its outline.
    const shape=page.locator('.presentation-canvas svg text').filter({hasText:'Introductory examples'}).first();
    const sb=await shape.boundingBox();if(!sb)throw Error('No shape target');
    await page.mouse.click(sb.x+sb.width/2,sb.y+sb.height/2);await painted(page);
    await page.locator('.presentation-canvas .pptx-surface__outline').last().waitFor({state:'visible'});let outline=await page.locator('.presentation-canvas .pptx-surface__outline').last().boundingBox();if(!outline)throw Error('No shape outline');
    const shapeBefore=await shape.boundingBox();
    measurements.push(await timed(page,'drag',()=>movePointer(page,outline.x+outline.width/4,outline.y,70,25)));
    const shapeAfter=await shape.boundingBox();if(Math.abs(shapeAfter.x-shapeBefore.x)<10)throw Error('Shape drag did not move');
    const imageNodes=page.locator('.presentation-canvas svg image');const imageIndex=await imageNodes.evaluateAll(ns=>ns.map((n,i)=>({i,area:n.getBoundingClientRect().width*n.getBoundingClientRect().height})).sort((a,b)=>b.area-a.area)[0].i);const image=imageNodes.nth(imageIndex);const ib=await image.boundingBox();if(!ib)throw Error('No picture');
    await page.mouse.click(ib.x+15,ib.y+15);await painted(page);
    await page.locator('.presentation-canvas .pptx-surface__handle--nw').waitFor({state:'visible'});const handles=await page.locator('.presentation-canvas').evaluate(el=>[...el.querySelectorAll('[class]')].filter(n=>/handle/.test(n.getAttribute('class'))).map(n=>({c:n.getAttribute('class'),r:n.getBoundingClientRect().toJSON()})));
    const h=handles.find(h=>h.c==='pptx-surface__handle pptx-surface__handle--nw');if(!h)throw Error('No resize handle '+JSON.stringify(handles));
    const imageBefore=await image.boundingBox();
    measurements.push(await timed(page,'resize',()=>movePointer(page,h.r.x+h.r.width/2,h.r.y+h.r.height/2,-50,-30)));
    const imageAfter=await image.boundingBox();if(Math.abs(imageAfter.width-imageBefore.width)<5)throw Error('Picture resize did not resize');
    }
    const rail=page.locator('.presentation-slide-list');await rail.evaluate(el=>{el.scrollTop=0;});await page.waitForFunction(()=>document.querySelector('.presentation-slide-list').scrollTop===0);await painted(page);await rail.hover();
    measurements.push(await timed(page,'scroll',async()=>{for(let i=0;i<30;i++){await page.mouse.wheel(0,400);await page.waitForTimeout(20);}},()=>page.waitForFunction(()=>{const n=document.querySelector('.presentation-slide-list');return n.scrollTop+n.clientHeight>=n.scrollHeight-4;})));
    railProof=await railReceipt(page,`${deck}-${variant}-${process.env.ROUND??0}-${run}`,variant!=='before');
    if(!process.env.RAIL_ONLY){await selectSlide(page,1);await page.getByRole('button',{name:'Slide 1',exact:true}).focus();
    for(let i=0;i<20;i++)measurements.push(await timed(page,'switch',()=>page.keyboard.press('ArrowDown'),()=>page.waitForFunction(n=>document.querySelector(`button[aria-label="Slide ${n}"]`)?.getAttribute('aria-current')==='true',i+2)));
    for(const action of ['Undo','Redo'])measurements.push(await timed(page,action.toLowerCase(),()=>page.getByRole('button',{name:action,exact:true}).click()));
    await selectSlide(page,3);const expectedReorder=await page.locator('.presentation-canvas .pptx-surface__slide text').first().textContent();
    measurements.push(await timed(page,'reorder',()=>page.getByRole('button',{name:'Slide 3',exact:true}).dragTo(page.getByRole('button',{name:'Slide 1',exact:true}))));
    await selectSlide(page,1);await page.waitForFunction(expected=>document.querySelector('.presentation-canvas .pptx-surface__slide text')?.textContent===expected,expectedReorder);}
   }
   if(errors.length)throw Error(errors.join(';'));
   if(run>=0)results.push({deck:variant==='current'?deck:deck+' '+variant,run,measurements,railProof,errors,wasm,metafiles:await page.evaluate(()=>window.bench.metafiles),phases:await page.evaluate(()=>window.bench.phases),thumbnails:await page.evaluate(()=>window.bench.thumbnails),bitmaps:await page.evaluate(()=>window.bench.bitmaps),openingMarks:await page.evaluate(()=>performance.getEntriesByType("mark").map(m=>({name:m.name,at:m.startTime,detail:m.detail}))),resources:await page.evaluate(()=>performance.getEntriesByType("resource").map(r=>({name:r.name,start:r.startTime,ms:r.duration,bytes:r.transferSize}))),freezes:await page.evaluate(()=>window.bench.frames.filter(f=>f.gap>50))});
   console.error(`${deck} ${variant} run ${run<0?'warmup':run+1} complete`);
  }catch(e){failures.push({deck,variant,run,error:String(e),stack:e.stack,pageErrors:errors});await page.screenshot({path:join(root,'failure-'+deck+'.png')});console.error(failures.at(-1));break;}
  finally{if(profile){const p=await profile.send('Profiler.stop');const {metrics}=await profile.send('Performance.getMetrics');p.profile.navigationStart=metrics.find(m=>m.name==='NavigationStart')?.value*1000000;p.profile.measurements=measurements;await writeFile(join(root,`profile-${deck}-${run}.json`),JSON.stringify(p.profile));}await page.close();await heldLock();heldLock=null;}
 }
}finally{await browser.close();if(heldLock)await heldLock();server.close();}
const table=[];
for(const deck of [...new Set(results.map(r=>r.deck))])for(const name of ['open','title','bullets','drag','resize','scroll','switch','undo','redo','reorder','save']){
 const ms=results.filter(r=>r.deck===deck).flatMap(r=>name==='save'?r.measurements.filter(m=>m.save).map(m=>({...m.save,ms:m.save.elapsed})):r.measurements.filter(m=>m.name===name));if(!ms.length)continue;
 const values=ms.flatMap(m=>name==='save'?[m.gap]:m.keys??([ 'drag','resize','scroll'].includes(name)?[m.gap]:[m.ms]));
 table.push({deck,operation:name,samples:values.length,median:+percentile(values,.5).toFixed(1),p95:+percentile(values,.95).toFixed(1),max:+Math.max(...values).toFixed(1),freeze:+Math.max(...ms.map(m=>m.gap)).toFixed(1)});
}
const output={node:process.version,kernel:release(),cpus:cpus().length,loadavg:loadavg(),browserVersion:browser.version(),platform:process.platform,browser:process.env.BROWSER??'webkit',runs:count,warmups:1,afterDist:process.env.AFTER_DIST??'dist',results,failures,table};await writeFile(join(root,process.env.OUTPUT??'results.json'),JSON.stringify(output,null,2));console.log(JSON.stringify(output));console.table(table);if(failures.length)process.exitCode=1;
