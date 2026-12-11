import assert from 'node:assert/strict';

export async function proveColdTyping(page, fixture) {
  await page.waitForFunction(()=>pdfProfiles.some(pdf=>pdf.firstPaint));
  const initial=await page.evaluate(async({marker,offset})=>{
    const {EditorView}=await import('/assets/bench.js');window.CMView=EditorView;window.view=EditorView.findFromDOM(document.querySelector('.cm-editor'));
    const position=view.state.doc.toString().indexOf(marker)+offset;
    view.dispatch({selection:{anchor:position}});view.focus();
    return {at:performance.now(),profiles:pdfProfiles.length,preparationPending:!compilerRequests[0].finished};
  },fixture);
  assert.equal(initial.preparationPending,true,'this proof must type during first-use preparation');
  const typed=' responsive '.repeat(8)+' FinalColdMarker';
  for(let key=0;key<typed.length;key++){
    if(key===typed.length-1)await page.evaluate(()=>{window.expectedPaintMarker='FinalColdMarker';});
    await page.keyboard.type(typed[key]);await page.waitForTimeout(8);
  }
  const during=await page.evaluate(count=>pdfProfiles.slice(count).filter(pdf=>pdf.firstDraw).length,initial.profiles);
  assert.ok(during>0,'cold preparation must admit changed pages during typing');
  const expected=await page.evaluate(()=>new TextEncoder().encode(CMView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString()).byteLength);
  await page.waitForFunction(expected=>compilerRequests.at(-1)?.sourceBytes===expected&&compilerRequests.at(-1)?.finished&&pdfProfiles.at(-1)?.firstPaint,expected);
  await page.waitForFunction(()=>pdfProfiles.at(-1)?.markerCheck?.matches===true).catch(async error=>{console.log('COLD_MARKER_FAILURE',JSON.stringify(await page.evaluate(()=>({source:document.querySelector('.cm-content').innerText,requests:compilerRequests.slice(-3),profiles:pdfProfiles.slice(-3),compile:lastRealCompile}))));throw error;});
  return {...initial,visibleUpdatesWhileTyping:during,...await page.evaluate(()=>{window.expectedPaintMarker=undefined;return {done:performance.now(),compile:lastRealCompile,requests:compilerRequests.length,marker:pdfProfiles.at(-1).markerCheck};})};
}
