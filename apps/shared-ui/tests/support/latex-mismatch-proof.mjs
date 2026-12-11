import assert from 'node:assert/strict';
// Inject a bad candidate at the process/IPC boundary, keeping the real frontend,
// native fallback engine and sandbox. This is not used for latency samples.
export async function proveMismatch(page, pdf, scrollTarget=0) {
  let reading;
  if(scrollTarget){
    await page.evaluate(target=>{const viewport=document.querySelector('.pdf-viewport');viewport.scrollTop=document.querySelector(`[data-pdf-page="${target}"]`).offsetTop+120;},scrollTarget);
    await page.waitForFunction(target=>document.querySelector(`[data-pdf-page="${target}"] canvas`)?.width>300,scrollTarget);
    reading=await page.evaluate(()=>{const before=document.querySelector('.pdf-viewport').scrollTop;window.mismatchReading={before,min:before,max:before,running:true};const sample=()=>{if(!mismatchReading.running)return;const top=document.querySelector('.pdf-viewport').scrollTop;mismatchReading.min=Math.min(mismatchReading.min,top);mismatchReading.max=Math.max(mismatchReading.max,top);requestAnimationFrame(sample);};requestAnimationFrame(sample);return {before};});
  }
  await page.evaluate(pdf=>{
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.mismatchInjected=false;
    window.__TAURI_INTERNALS__.invoke=(command,args,options)=>{
      if(command==='latex_compile'&&!window.mismatchInjected){
        const message=args.onPreview.onmessage;
        args.onPreview.onmessage=bytes=>{
          const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes),view=new DataView(data.buffer,data.byteOffset,data.byteLength);
          const metadata=JSON.parse(new TextDecoder().decode(data.subarray(12,12+view.getUint32(0,true))));
          if(metadata.instant&&!window.mismatchInjected){
            window.mismatchInjected=true;
            const json=new TextEncoder().encode(JSON.stringify({...metadata,instant:true})),packet=new Uint8Array(12+json.length+pdf.length),header=new DataView(packet.buffer);
            header.setUint32(0,json.length,true);header.setUint32(4,pdf.length,true);packet.set(json,12);packet.set(pdf,12+json.length);message(packet);
          }else message(bytes);
        };
      }
      return invoke(command,args,options);
    };
  },[...pdf]);
  await page.keyboard.press('x');
  await page.waitForFunction(()=>mismatchInjected&&instantDisables.length>0);
  await page.keyboard.press('y');
  const expected=await page.evaluate(()=>new TextEncoder().encode(CMView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString()).byteLength);
  await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished,expected);
  await page.waitForFunction(()=>pdfProfiles.at(-1)?.firstPaint);
  if(reading){reading=await page.evaluate(()=>{mismatchReading.running=false;return {...mismatchReading,after:document.querySelector('.pdf-viewport').scrollTop};});assert.ok(Math.abs(reading.after-reading.before)<1&&Math.abs(reading.min-reading.before)<1,`mismatch moved reading position: ${JSON.stringify(reading)}`);}
  return {...await page.evaluate(()=>({injected:mismatchInjected,disabled:instantDisables.length,nextPreviews:compilerRequests.at(-1).previews,finalDiagnostics:lastRealCompile.diagnostics})),reading};
}
