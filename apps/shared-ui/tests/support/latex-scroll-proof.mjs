import assert from 'node:assert/strict';
export async function proveReadingPosition(page, target=40) {
  await page.evaluate(target=>{window.expectedPaintMarker=undefined;const viewport=document.querySelector('.pdf-viewport'),element=document.querySelector(`[data-pdf-page="${target}"]`);viewport.scrollTop=element.offsetTop+120;},target);
  await page.waitForFunction(target=>document.querySelector(`[data-pdf-page="${target}"] canvas`)?.width>300,target);
  const before=await page.evaluate(()=>document.querySelector('.pdf-viewport').scrollTop);
  await page.evaluate(()=>{view=CMView.findFromDOM(document.querySelector('.cm-editor'));view.dispatch({selection:{anchor:view.state.doc.toString().indexOf('Observation')+11}});view.focus();});
  await page.keyboard.press('z');
  const expected=await page.evaluate(()=>new TextEncoder().encode(view.state.doc.toString()).byteLength);
  await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished&&pdfProfiles.at(-1)?.firstPaint,expected);
  const after=await page.evaluate(()=>document.querySelector('.pdf-viewport').scrollTop);
  assert.ok(Math.abs(after-before)<1,`reading position moved ${before} → ${after}`);
  await page.evaluate(()=>{document.querySelector('.pdf-viewport').scrollTop=0;});
  return {target,before,after};
}
