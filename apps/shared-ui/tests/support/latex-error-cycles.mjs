import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

export async function proveErrorRecovery(page, root) {
  const residents=()=>execFileSync('ps',['-axo','pid,comm'],{encoding:'utf8'}).split('\n').filter(line=>line.includes(root)&&line.endsWith('/phitex')).map(line=>Number(line.trim().split(/\s+/)[0]));
  const rows=[];
  const canvasHash=()=>page.evaluate(()=>{const canvas=document.querySelector('.pdf-page canvas'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let hash=2166136261;for(let i=0;i<data.length;i+=4){hash^=data[i]|data[i+1]<<8|data[i+2]<<16|data[i+3]<<24;hash=Math.imul(hash,16777619);}return hash>>>0;});
  for(const continuous of [false,true])for(let cycle=0;cycle<5;cycle++){
    const kind=cycle%3,marker=`RecoveryMarker${continuous?'Burst':'Single'}${cycle}`;
    const body=kind===0?`\\section{${marker}`:kind===1?`\\begin{itemize}\\item ${marker}`:`${marker} $x+y`;
    const source=`\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const before=await canvasHash(),beforeResidents=residents();
    const expected=await page.evaluate(source=>{window.expectedPaintMarker=undefined;activeEdit=null;view=CMView.findFromDOM(document.querySelector('.cm-editor'));view.dispatch({changes:{from:0,to:view.state.doc.length,insert:source},selection:{anchor:source.indexOf('\n\\end{document}')}});view.focus();return new TextEncoder().encode(source).byteLength;},source);
    await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished&&lastRealCompile.diagnostics.some(d=>d.severity==='error'),expected);
    await page.getByRole('button',{name:/^\d+ errors?$/}).waitFor();
    assert.equal(await canvasHash(),before,'ordinary errors must retain the last good painted page');
    const errorResidents=residents();
    if(continuous)await page.keyboard.type(kind===2?'+x'.repeat(30):' continuing'.repeat(12),{delay:8});
    if(kind===1)await page.keyboard.type('\\end{itemize',{delay:continuous?8:25});
    const fixingResidents=residents();
    const count=await page.evaluate(marker=>{window.expectedPaintMarker=marker;activeEdit={start:performance.now()};tracking=true;return pdfProfiles.length;},marker);
    await page.keyboard.press(kind===2?'$':'}');
    const fixedBytes=await page.evaluate(()=>new TextEncoder().encode(CMView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString()).byteLength);
    await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished&&!lastRealCompile.diagnostics.some(d=>d.severity==='error'),fixedBytes);
    await page.waitForFunction(count=>pdfProfiles.slice(count).some(p=>p.firstPaint&&p.markerCheck?.matches),count);
    const row=await page.evaluate(({count,continuous,cycle,kind})=>{const profiles=pdfProfiles.slice(count).filter(p=>p.firstPaint&&p.markerCheck?.matches).sort((a,b)=>a.firstPaint-b.firstPaint),first=profiles[0];return {continuous,cycle:cycle+1,kind:['half section','begin without end','unclosed math'][kind],changedMs:first.firstPaint-activeEdit.key,settledMs:Math.max(activeEdit.final,profiles.at(-1).firstPaint)-activeEdit.key,previews:compilerRequests.at(-1).previews,disabled:instantDisables.length,marker:first.markerCheck.matches};},{count,continuous,cycle,kind});
    assert.equal(row.disabled,0,'document syntax errors must not disable the resident');
    row.residents={before:beforeResidents,error:errorResidents,fixing:fixingResidents,after:residents()};
    assert.equal(row.residents.before.length,1,'the session needs a real resident');
    assert.deepEqual(row.residents.after,row.residents.before,`ordinary errors must preserve the resident: ${JSON.stringify(row)}`);
    assert.ok(row.previews.every(p=>!p.disabled),'the first correction must remain eligible for the fast engine');
    rows.push(row);console.log('ERROR_RECOVERY',JSON.stringify(row));
    await page.evaluate(()=>{activeEdit=null;tracking=false;window.expectedPaintMarker=undefined;});
  }
  return rows;
}
