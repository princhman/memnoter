import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {projectAction} from './latex-app.mjs';

export async function proveExactExport(page) {
  await page.evaluate(()=>{
    const invoke=__TAURI_INTERNALS__.invoke;
    const pdf=bytes=>{const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes),view=new DataView(data.buffer,data.byteOffset,data.byteLength);return data.subarray(12+view.getUint32(0,true),12+view.getUint32(0,true)+view.getUint32(4,true));};
    const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    __TAURI_INTERNALS__.invoke=async(command,args,options)=>{
      if(command==='latex_compile'){
        const message=args.onPreview.onmessage;
        args.onPreview.onmessage=bytes=>{const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes),view=new DataView(data.buffer,data.byteOffset,data.byteLength),meta=JSON.parse(new TextDecoder().decode(data.subarray(12,12+view.getUint32(0,true))));if(meta.instant&&view.getUint32(4,true))void hash(pdf(bytes)).then(value=>window.exportCandidateHash=value);message(bytes);};
      }
      const result=await invoke(command,args,options);
      if(command==='latex_compile'){
        window.exportNativeHash=await hash(pdf(result));
        if(window.holdExportFinal)await new Promise(resolve=>window.releaseExportFinal=resolve);
      }
      return result;
    };
    const source='\\documentclass{article}\n\\begin{document}ExportMarker.\\end{document}\n';
    window.expectedPaintMarker='ExportMarker';view=CMView.findFromDOM(document.querySelector('.cm-editor'));view.dispatch({changes:{from:0,to:view.state.doc.length,insert:source},selection:{anchor:source.indexOf('ExportMarker')+'ExportMarker'.length}});view.focus();
  });
  await page.waitForFunction(()=>window.exportNativeHash&&pdfProfiles.at(-1)?.markerCheck?.matches===true&&!document.querySelector('.latex-compile-state').textContent.includes('Compiling'));
  const downloadHash=async()=>{const pending=page.waitForEvent('download');await projectAction(page,'Download PDF');const download=await pending;const bytes=await readFile(await download.path());return createHash('sha256').update(bytes).digest('hex');};
  const initial=await page.evaluate(()=>exportNativeHash);
  assert.equal(await downloadHash(),initial,'baseline export must be the native authoritative PDF');
  await page.evaluate(()=>{holdExportFinal=true;window.exportCandidateHash=undefined;window.expectedPaintMarker='ExportMarkerh';view.focus();});
  await page.keyboard.press('h');
  await page.waitForFunction(()=>window.releaseExportFinal&&window.exportCandidateHash&&pdfProfiles.at(-1)?.markerCheck?.matches===true);
  const candidate=await page.evaluate(()=>exportCandidateHash),exact=await page.evaluate(()=>exportNativeHash),during=await downloadHash();
  assert.equal(during,initial,'an instant candidate cannot become the exported PDF');
  assert.notEqual(exact,initial,'the changed marker must change the authoritative PDF');
  await page.evaluate(()=>{holdExportFinal=false;releaseExportFinal();});
  await page.waitForFunction(()=>!document.querySelector('.latex-compile-state').textContent.includes('Compiling'));
  const settled=await downloadHash();assert.equal(settled,exact,'settled export must be the new authoritative native PDF');
  await page.evaluate(()=>{window.expectedPaintMarker=undefined;});
  return {initialExactSha256:initial,candidateSha256:candidate,changedExactSha256:exact,duringCandidateSha256:during,afterSettlementSha256:settled};
}
