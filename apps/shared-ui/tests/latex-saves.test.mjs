import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';
import { latexApp, newLatex, leaveLatex, projectAction, projectFilesAction } from './support/latex-app.mjs';
import { blankProject, packProject, unpackProject } from '../src/lib/latex/archive.ts';

// One server for the whole file: every test still gets its own browser and
// storage, but the app's modules are compiled once.
const harness = browserHarness(import.meta.url);
let server;
test.before(async () => {
  server = await harness.createServer({server:{port:0,strictPort:false},logLevel:'error'});
  await server.listen();
});

test('Files creates a LaTeX project; worker autosave, close and reload preserve source, assets and file undo', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally { await browser?.close(); }
});

test('failed save retains the draft across leaving, reopening and retry; quit and page lifecycle freeze and flush', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally { await browser?.close(); }
});
const sourceModules=new WeakMap();
function observeSource(page) { page.on('request',request=>{if(request.url().includes('codemirror_view.js'))sourceModules.set(page,request.url());}); }
async function sourceState(page) {
  return page.evaluate(async url=>{const {EditorView}=await import(url);const view=EditorView.findFromDOM(document.querySelector('.cm-editor'));return {text:view.state.doc.toString(),head:view.state.selection.main.head};},sourceModules.get(page));
}
test('typing through own saves survives every document-list receipt before, during and after acknowledgement', {timeout:120000}, async () => {
  let browser;
  try {
    browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally {await browser?.close();}
});
test('a remote change mid-typing preserves all local keystrokes in one conflicted ZIP and retains the remote original', {timeout:120000}, async () => {
  let browser;
  try {
    browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}}),origin=`http://localhost:${server.httpServer.address().port}`;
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
  } finally {await browser?.close();}
});
test('a delayed read of a deleted project cannot replace the recovered LaTeX draft or leave it downloading', {timeout:120000}, async()=>{
  let browser;
  try {
    browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}}),origin=`http://localhost:${server.httpServer.address().port}`;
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
  }finally{await browser?.close();}
});
test('typing from a loaded project after an unavailable remote notification uses the loaded receipt and preserves both ZIPs', {timeout:120000}, async()=>{
  let browser;
  try{
    browser=await harness.webkit.launch();const page=await browser.newPage({viewport:{width:1440,height:900}});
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
  }finally{await browser?.close();}
});
test('a clean remote revision retires the old editable view before its replacement ZIP finishes opening', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), zipModules = [];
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
  } finally { await browser?.close(); }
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
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}}), origin = `http://localhost:${server.httpServer.address().port}`;
    await newLatex(page, origin);
    await page.evaluate(async bytes => { const {addDocumentBytes} = await import('/src/lib/documents.ts'); await addDocumentBytes({moduleId:'module',name:'Encodings.tex',bytes}); }, bytes);
    await page.goto(origin+'/files/latex-1'); await page.locator('.cm-content').waitFor();
    const originalArchive = await page.evaluate(() => window.latexApp.content['latex-1']);
    await page.locator('.cm-content').click(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('Temporary edit'); await page.keyboard.press('ControlOrMeta+z');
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
  } finally { await browser?.close(); }
});

test('a size-refused archive retains its editable draft across leaving, reopening and removing the oversized asset', {timeout:120000}, async () => {
  let browser;
  try {
    browser = await harness.webkit.launch(); const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  } finally { await browser?.close(); }
});
