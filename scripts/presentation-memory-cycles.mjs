import {cpus,loadavg,release} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {resolve,dirname,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(join(process.cwd(),'package.json'));
const {webkit,chromium}=require('playwright');
const root=process.env.BENCH_KIT??dirname(fileURLToPath(import.meta.url));
const only=process.env.DECK;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.png':'image/png'};
const activeDist=process.env.DIST??'dist';
let latestBytes;
const server=createServer(async(req,res)=>{try{
 if(req.method==='POST'){const chunks=[];for await(const chunk of req)chunks.push(chunk);latestBytes=Buffer.from(Buffer.concat(chunks).toString(),'base64');res.end('ok');return;}
 const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 if(path.startsWith('/deck/')) {const bytes=latestBytes??await readFile(join(root,'decks',path.split('/').pop())); res.setHeader('Content-Type','text/plain');res.end(new URL(req.url,'http://localhost').searchParams.has('binary')?bytes:bytes.toString('base64'));return;}
 let file=resolve(root,activeDist,'.'+path); if(!file.startsWith(resolve(root,activeDist)+'/')) file=join(root,activeDist,'index.html');
 try{if(!(await stat(file)).isFile()) throw Error();}catch{file=join(root,activeDist,'index.html');}
 res.setHeader('Content-Type',mime[extname(file)]??'application/octet-stream');
 createReadStream(file).pipe(res);
}catch(e){res.statusCode=500;res.end(String(e));}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
async function init(page,deck){
 await page.route('https://api.github.com/**',r=>r.fulfill({status:404,body:'{}'}));
 await page.addInitScript(({deck})=>{
  window.__MEMNOTER_TEST__=true;let cb=0;
  const record={id:'deck',moduleId:'module',moduleName:'Notes',name:'Lecture.pptx',kind:'pptx',size:0,pageCount:null,createdAt:0,available:true,contentId:'v1'};
  const state=window.fixture={record,saves:0,imported:false};
  const invoke=async(command,args)=>{
   if(command==='core')return invoke(args.command,args.args);
   if(command.startsWith('plugin:'))return 1;
   if(command==='modules')return [{id:'module',name:'Notes'}];
   if(command==='get_content')return {state:[],updates:[],files:[]};
   if(command==='list_documents')return state.imported?[{...record}]:[];
   if(command==='pick_documents'){state.imported=true;return [{Ok:{kind:'document',document:{...record}}}];}
   if(command==='read_document_content'){return {contentId:record.contentId,base64:await(await fetch('/deck/'+deck+'.pptx')).text()};}
   if(command==='save_document_content'){
    if(args.expectedContentId!==record.contentId)throw Error('STALE_DOCUMENT_CONTENT');
    await fetch('/save',{method:'POST',body:args.bytesBase64}); record.contentId='save-'+(++state.saves);return {...record};
   }
   if(command==='publish_document')return {...record};
   return [];
  };
  window.__TAURI_INTERNALS__={transformCallback:()=>++cb,unregisterCallback(){},metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},convertFileSrc:p=>p,invoke};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
 },{deck});
}

const existingPids=new Set(execFileSync('ps',['-axo','pid'],{encoding:'utf8'}).trim().split(/\s+/).map(Number));
const browser=await (process.env.BROWSER==='chromium'?chromium:webkit).launch();
const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.DPR??2)});
page.setDefaultTimeout(30000);
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const samples=[];
let cdp;
if(process.env.BROWSER==='chromium'){cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');}
async function sample(stage){
 if(process.env.GC==='1')await page.requestGC();
 const dom=await page.evaluate(()=>({nodes:document.querySelectorAll('*').length,fonts:document.fonts.size,saves:window.fixture?.saves,svgNodes:document.querySelectorAll('.presentation-rail svg *').length,bitmaps:document.querySelectorAll('.presentation-thumbnail > img').length,bitmapBytes:[...document.querySelectorAll('.presentation-thumbnail > img')].reduce((n,image)=>n+image.naturalWidth*image.naturalHeight*4,0)}));
 const metrics=cdp?(await cdp.send('Performance.getMetrics')).metrics:[];
 const processes=execFileSync('ps',['-axo','pid,ppid,rss,comm'],{encoding:'utf8'}).split('\n').filter(l=>/WebKitWebProcess|com.apple.WebKit.WebContent|MiniBrowser|WPEWebProcess/.test(l)&&!existingPids.has(Number(l.trim().split(/\s+/)[0])));
 const footprints=[];
 if(process.platform==='darwin')for(const line of processes.filter(line=>line.includes('com.apple.WebKit.WebContent'))){
  const pid=line.trim().split(/\s+/)[0];
  try{const summary=execFileSync('vmmap',['-summary',pid],{encoding:'utf8',maxBuffer:4*1024*1024});footprints.push({pid,physicalFootprint:summary.match(/^Physical footprint:.*$/im)?.[0],summary});}catch(error){footprints.push({pid,error:String(error)});}
 }
 const item={stage,at:Date.now(),...dom,metrics,processes,footprints};samples.push(item);console.log(JSON.stringify(item));
}
try{
 await init(page,only??'100');await page.goto(origin+'/files?module=module');await page.getByRole('button',{name:'Add file',exact:true}).click();
 if(process.env.HIDE_RAIL==='1')await page.addStyleTag({content:'.presentation-rail{display:none!important}'});
 await sample('baseline');
 for(let i=0;i<Number(process.env.CYCLES??10);i++){
  await page.getByRole('link',{name:/Lecture/}).click();
  await page.waitForFunction(()=>!document.querySelector('button[aria-label="Text box"]')?.disabled&&!!document.querySelector('.presentation-canvas svg text'));
  await pause(1000);
  if(i>0&&!await page.locator('.presentation-canvas').evaluate((el,n)=>el.textContent.includes('cycle'+n),i-1))throw Error('Reopened edit missing at cycle '+i);
  await sample('open-'+(i+1));
  const target=page.locator('.presentation-canvas svg text').first(),box=await target.boundingBox();
  await page.mouse.dblclick(box.x+Math.min(20,box.width/2),box.y+box.height/2);await page.keyboard.press('Home');await page.keyboard.type('cycle'+i+' ',{delay:45});
  const saves=await page.evaluate(()=>window.fixture.saves);
  await page.getByRole('button',{name:'Files',exact:true}).last().click();
  await page.waitForFunction(n=>!document.querySelector('.presentation-editor')&&window.fixture.saves>n,saves);
  await sample('closed-'+(i+1));
  if(i===0&&process.env.BASELINE_REST!=='0')for(let tick=0;tick<6;tick++){await pause(10000);await sample('first-rest-'+(tick+1));}
 }
 for(let i=0;i<6;i++){await pause(10000);await sample('rest-'+(i+1));}
 if(cdp&&process.env.SNAPSHOT){const chunks=[];cdp.on('HeapProfiler.addHeapSnapshotChunk',e=>chunks.push(e.chunk));await cdp.send('HeapProfiler.takeHeapSnapshot');await writeFile(process.env.SNAPSHOT,chunks.join(''));}
 if(errors.length)throw Error(errors.join(';'));
}catch(error){errors.push(String(error));process.exitCode=1;console.error(error);}
finally{await writeFile(join(root,process.env.OUTPUT??'memory-results.json'),JSON.stringify({browser:browser.version(),platform:process.platform,kernel:release(),cpus:cpus().length,loadavg:loadavg(),forcedGC:process.env.GC==='1',dist:activeDist,samples,errors},null,2));await browser.close();server.close();}
