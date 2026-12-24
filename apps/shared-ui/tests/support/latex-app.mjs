import { newDocument } from './new-document.mjs';

// A byte-backed desktop bridge: refreshes reopen the last persisted ZIP.
export function latexApp() {
  const state = JSON.parse(localStorage.getItem('latex-app') ?? 'null') ?? { records: [], content: {}, saves: 0 };
  const persist = () => localStorage.setItem('latex-app', JSON.stringify(state));
  window.latexApp = state;
  const blobs = new Map(),callbacks = new Map(),eventListeners=new Map();let callbackId=0,listenerId=0;
  const progress=payload=>{for(const [id,listener] of eventListeners)if(listener.event==='latex-install-progress')listener.callback({event:listener.event,payload,id});};
  window.addEventListener('latex-host-progress',event=>progress(event.detail));
  function packet(result) {
    const metadata = new TextEncoder().encode(JSON.stringify({diagnostics:result.diagnostics,ms:result.ms})), pdf = new Uint8Array(result.pdf ?? []), synctex = new Uint8Array(result.synctex ?? []);
    const bytes = new Uint8Array(12+metadata.length+pdf.length+synctex.length), header = new DataView(bytes.buffer);
    header.setUint32(0,metadata.length,true);header.setUint32(4,pdf.length,true);header.setUint32(8,synctex.length,true);
    bytes.set(metadata,12);bytes.set(pdf,12+metadata.length);bytes.set(synctex,12+metadata.length+pdf.length);return bytes.buffer;
  }
  window.installTestBridge({ tauri: { transformCallback:callback=>{const id=++callbackId;callbacks.set(id,callback);return id;},unregisterCallback:id=>callbacks.delete(id),invoke: async (command, args, options) => {
    if (command.startsWith('latex_') && window.latexHostUrl) {
      const payload = command === 'latex_put_blob' ? {hash:options.headers['x-latex-hash'],bytes:Array.from(args)} : args;
      const response = await fetch(window.latexHostUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command,args:payload ?? {}})});
      const reader = response.body.getReader(), decoder = new TextDecoder();let pending='',result;
      try {
      while(true){const chunk=await reader.read();if(chunk.done)break;pending+=decoder.decode(chunk.value,{stream:true});let end;while((end=pending.indexOf('\n'))>=0){const item=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);if(item.type==='error')throw new Error(item.result);if(item.type==='preview'){window.realPreviewCount=(window.realPreviewCount??0)+1;args.onPreview?.onmessage(packet(item.result));}else if(item.type==='progress'){progress(item.result);}else result=item.result;}}
      if(command==='latex_sync_inverse')window.lastSourceLocation=result;
      if(command==='latex_compile'){window.realCompileCount=(window.realCompileCount??0)+1;window.lastRealCompile={ms:result.ms,diagnostics:result.diagnostics,pdfBytes:result.pdf?.length??0};return packet(result);}return result;
      } finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
    }
    // Explicit fixture compiler for unit/browser tests; demos set latexHostUrl.
    if(command==='latex_status')return {installed:true,sandboxed:true,reason:null};
    if(command==='latex_missing_blobs')return args.hashes.filter(hash=>!blobs.has(hash));
    if(command==='latex_put_blob'){blobs.set(options.headers['x-latex-hash'],args);return;}
    if(command==='latex_cancel')return;
    if(command==='latex_sync_forward')return state.forwardPoint??null;
    if(command==='latex_sync_inverse')return null;
    if(command==='latex_compile'){
      const {sampleCompiler}=await import(location.origin+'/src/lib/latex/stub-compiler.ts'),{memoryProject}=await import(location.origin+'/src/lib/latex/project.ts');
      const project=memoryProject(Object.entries(args.project.files).map(([name,hash])=>[name,blobs.get(hash)]),args.project.mainFile);
      return packet(await sampleCompiler.compile(project,new AbortController().signal));
    }
    if(command==='plugin:event|listen'){const id=++listenerId;eventListeners.set(id,{event:args.event,handler:args.handler,callback:callbacks.get(args.handler)});return id;}
    if(command==='plugin:event|unlisten'){const listener=eventListeners.get(args.eventId);if(listener)window.__TAURI_INTERNALS__.unregisterCallback(listener.handler);eventListeners.delete(args.eventId);return;}
    if (command.startsWith('plugin:')) return 1;
    if (command === 'modules') return [{ id: 'module', name: 'Research' }];
    if (command === 'save_file') { const id = crypto.randomUUID(); (window.assets ??= {})[id] = args.bytes; return { id, path: id, file_type: args.mimeType }; }
    if (command === 'read_file' && window.assets?.[args.fileId]) return { bytes: window.assets[args.fileId] };
    if (command === 'list_documents') return structuredClone(state.records).map(record => ({...record, ...(state.listReceipt ? {contentId:state.listReceipt} : {}), ...(state.metadataName ? {name:state.metadataName} : {})}));
    if (command === 'add_document_bytes') {
      const record = { id: 'latex-' + state.records.length, moduleId: args.moduleId, moduleName: 'Research', kind: 'latex', name: args.name, size: args.bytes.length, pageCount: null, createdAt: 1, available: true, contentId: 'v0' };
      state.records.push(record); state.content[record.id] = btoa(String.fromCharCode(...args.bytes)); persist(); return structuredClone(record);
    }
    if (command === 'read_document_content') { const record=state.records.find(record=>record.id===args.id); if(!record) throw new Error('Document not found'); return {contentId:record.contentId,base64:state.content[args.id]}; }
    if (command === 'save_document_content') {
      if (state.failSaves) throw new Error('Disk full');
      if (args.bytesBase64.length > Math.ceil(50*1024*1024/3)*4) throw new Error('Document exceeds the 50 MB limit');
      if (state.holdSaves) { state.saveStarted = true; await new Promise(resolve => { window.releaseLatexSave = resolve; }); }
      const record = state.records.find(record => record.id === args.id);
      if (!record || record.contentId !== args.expectedContentId) throw new Error('STALE_DOCUMENT_CONTENT');
      record.contentId = 'v' + ++state.saves; state.content[record.id] = args.bytesBase64; persist(); return structuredClone(record);
    }
    if (command === 'resolve_document_conflict') {
      const original = state.records.find(record => record.id === args.id) ?? state.deletedRecords?.[args.id];
      const record = {...original, id:'latex-conflict-' + state.records.length, name:original.name + ' (conflicted copy)', contentId:'v' + ++state.saves};
      state.records.push(record); state.content[record.id] = args.bytesBase64; persist(); return structuredClone(record);
    }
    if (command === 'publish_document') return structuredClone(state.records.find(record => record.id === args.id));
    if (command === 'rename_document') { state.records.find(record => record.id === args.id).name = args.name; persist(); }
    return [];
  } } });
}
export async function newLatex(page, url) {
  await page.addInitScript(latexApp);
  await page.goto(url + '/files?module=module');
  await newDocument(page, 'New LaTeX document');
  await page.locator('.cm-content').waitFor();
}

export async function leaveLatex(page) {
  await page.getByRole('button',{name:'Select module section',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Files',exact:true}).click();
}
export async function projectAction(page, name) {
  await projectFilesAction(page, name);
}

export async function projectFilesAction(page, name) {
  await page.getByRole('button', { name: 'Project files', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await page.getByRole('menu').waitFor({ state: 'detached' });
}
