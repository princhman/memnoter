// Serialized into the real app entry by the production benchmark. All hooks
// live in the benchmark build or at browser/IPC boundaries.
export function installPreviewProfiler() {
  const callbacks=new Set(),register=__TAURI_INTERNALS__.transformCallback,unregister=__TAURI_INTERNALS__.unregisterCallback;
  __TAURI_INTERNALS__.transformCallback=(...args)=>{const id=register(...args);callbacks.add(id);return id;};
  __TAURI_INTERNALS__.unregisterCallback=id=>{callbacks.delete(id);return unregister(id);};
  window.liveCallbackCount=()=>callbacks.size;
  window.pdfProfiles=[];window.edits=[];window.frameGaps=[];window.typing=[];window.received=[];window.compilerRequests=[];window.instantDisables=[];window.compilerLifecycle=[];const payloadSizes=new Map();window.tracking=false;window.activeEdit=null;window.blankFrames=0;
  let previous;
  const frame=now=>{if(tracking&&previous){frameGaps.push({at:now,gap:now-previous});window.inspectPreviewFrame?.();}previous=now;requestAnimationFrame(frame);};requestAnimationFrame(frame);
  const documents=new WeakMap();
  window.retainedProfileDocuments=()=>pdfProfiles.filter(metrics=>documents.has(metrics)).length;
  const fonts=new WeakSet();
  const markerCheck=(m,page,canvas)=>{
    if (!window.expectedPaintMarker || page !== (window.expectedPaintPage ?? 1) || m.markerCheck) return;
    const expected=window.expectedPaintMarker, pdf=documents.get(m);
    if(!pdf)return;
    let ink=0;
    if(canvas){const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;for(let i=0;i<pixels.length;i+=64)if(pixels[i]<180&&pixels[i+1]<180&&pixels[i+2]<180&&pixels[i+3]>200)ink++;}
    m.markerCheck={expected,page,ink};
    pdf.getPage(page).then(p=>p.getTextContent()).then(text=>{m.markerCheck.matches=text.items.map(item=>item.str??'').join('').replace(/\s+/g,'').includes(expected.replace(/\s+/g,''));}).catch(error=>m.markerCheck.error=error.message);
  };
  const inspectFonts=(page,m)=>{
    for(const [,font] of page.commonObjs){
      if(!font?.getPathGenerator||fonts.has(font))continue;fonts.add(font);
      const path=font.getPathGenerator.bind(font);
      font.getPathGenerator=(...args)=>{const start=performance.now();const value=path(...args);m.glyphMs+=performance.now()-start;return value;};
    }
  };
  window.profileReuse=page=>{const m=page.profileMetrics;m.reused=true;if(!window.expectedPaintMarker||page.pageNumber===(window.expectedPaintPage??1))m.firstPaint??=performance.now();markerCheck(m,page.pageNumber,document.querySelector(`.pdf-page canvas`));};
  window.profileText=(page,render)=>{const m=page.profileMetrics,row={page:page.pageNumber,start:performance.now()};m.texts.push(row);return render().then(()=>row.end=performance.now());};
  window.profileQueue=(page,ms)=>{page.profileMetrics.textFrameWait+=ms;};
  window.profileEffect=page=>{const m=page.profileMetrics;m.effects++;return performance.now();};
  window.profileFingerprint=(page,start)=>{const m=page.profileMetrics;m.fingerprints.push({page:page.pageNumber,start,end:performance.now()});};
  window.profilePdf=task=>{
    const m={start:performance.now(),pages:[],renders:[],texts:[],fingerprints:[],fonts:0,glyphMs:0,textFrameWait:0,effects:0};pdfProfiles.push(m);window.profileCurrent=m;
    const destroy=task.destroy.bind(task);
    task.destroy=async()=>{await destroy();documents.delete(m);m.destroyed=true;};
    task.promise.then(pdf=>{
      documents.set(m,pdf);m.parsed=performance.now();m.numPages=pdf.numPages;
      const get=pdf.getPage.bind(pdf);
      pdf.getPage=async n=>{
        const row={page:n,start:performance.now()};m.pages.push(row);
        const page=await get(n);row.end=performance.now();page.profileMetrics=m;if(page.profiled)return page;page.profiled=true;
        const operators=page.getOperatorList.bind(page);
        page.getOperatorList=async args=>{
          const list=await operators(args);
          inspectFonts(page,m);
          return list;
        };
        const render=page.render.bind(page);
        page.render=args=>{
          const row={page:n,start:performance.now(),wait:0,cpu:0,slots:0};m.renders.push(row);
          const result=render(args),internal=result._internalRenderTask;
          const next=internal._nextBound,schedule=internal._scheduleNext.bind(internal);
          internal._nextBound=()=>{inspectFonts(page,m);if(row.waitingAt!==undefined){row.wait+=performance.now()-row.waitingAt;delete row.waitingAt;}const start=performance.now(),promise=next();row.cpu+=performance.now()-start;return promise;};
          internal._scheduleNext=()=>{row.waitingAt??=performance.now();row.slots++;schedule();};internal._scheduleNextBound=internal._scheduleNext.bind(internal);
          let cb;
          Object.defineProperty(result,'onContinue',{get:()=>cb,set:value=>{cb=resume=>{row.waitingAt??=performance.now();value(resume);};}});
          result.promise.then(()=>row.end=performance.now(),()=>row.cancelled=true);args.canvas.profile={m,row};return result;
        };
        return page;
      };
    });
    return task;
  };
  const presented=(canvas,copyMs)=>{
    const profile=canvas?.profile;if(!profile)return;
    const {m,row}=profile;markerCheck(m,row.page,canvas);row.copyMs=copyMs;row.draw=performance.now();if(!window.expectedPaintMarker||row.page===(window.expectedPaintPage??1))m.firstDraw??=row.draw;row.loadedBeforeDraw=m.pages.length;
    requestAnimationFrame(()=>setTimeout(()=>{row.paint=performance.now();if(!window.expectedPaintMarker||row.page===(window.expectedPaintPage??1))m.firstPaint??=row.paint;},0));
  };
  const replace=Element.prototype.replaceChildren;
  Element.prototype.replaceChildren=function(...nodes){const result=replace.apply(this,nodes);if(nodes[0] instanceof HTMLCanvasElement&&this.closest('.pdf-page'))presented(nodes[0],0);return result;};
  const draw=CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage=function(source,...args){const start=performance.now(),result=draw.call(this,source,...args);if(this.canvas.closest('.pdf-page'))presented(source,performance.now()-start);return result;};
  const add=document.fonts.add.bind(document.fonts);
  document.fonts.add=function(font){if(profileCurrent)profileCurrent.fonts++;return add(font);};
  const invoke=window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>{
    const m=window.activeEdit;let request;
    if(command==='latex_status'||command==='latex_close_project'||command==='latex_warm_project')window.compilerLifecycle.push({at:performance.now(),command,...args});
    if(command==='latex_disable_instant')window.instantDisables.push({at:performance.now(),...args});
    if(command==='latex_put_blob')payloadSizes.set(options.headers['x-latex-hash'],args.byteLength);
    if(m&&command==='latex_missing_blobs')m.uploadStart=performance.now();
    if(command==='latex_compile'){
      request={started:performance.now(),projectId:args.project.id,mainFile:args.project.mainFile,sourceBytes:payloadSizes.get(args.project.files[args.project.mainFile]),previews:[]};compilerRequests.push(request);
      if(m)m.compileStart=performance.now();
      const onmessage=args.onPreview.onmessage;
      args.onPreview.onmessage=bytes=>{
        const packet=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes),header=new DataView(packet.buffer,packet.byteOffset,packet.byteLength),meta=JSON.parse(new TextDecoder().decode(packet.subarray(12,12+header.getUint32(0,true))));
        request.previews.push({instant:meta.instant===true,disabled:meta.instant_disabled===true,ms:meta.ms});
        window.received.push(performance.now());
        if(m&&!m.bytes){m.bytes=performance.now();const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes),view=new DataView(data.buffer,data.byteOffset,data.byteLength);m.previewMs=JSON.parse(new TextDecoder().decode(data.subarray(12,12+view.getUint32(0,true)))).ms;}
        onmessage(bytes);
        if(m&&meta.final_pass===true&&!meta.instant){m.final??=performance.now();m.ms=meta.ms;}
      };
    }
    const result=await invoke(command,args,options);
    if(command==='latex_compile'){request.finished=performance.now();window.received.push(performance.now());if(m){m.final??=performance.now();m.ms??=lastRealCompile.ms;m.bytes??=m.final;m.previewMs??=m.ms;}}
    return result;
  };
  document.addEventListener('keydown',event=>{if(!event.target.closest('.cm-content'))return;const start=performance.now();if(activeEdit&&!activeEdit.key)activeEdit.key=start;requestAnimationFrame(()=>setTimeout(()=>typing.push(performance.now()-start),0));},true);
}
