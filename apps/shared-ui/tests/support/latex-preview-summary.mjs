const median=values=>{const sorted=values.toSorted((a,b)=>a-b);return sorted.length?sorted[Math.floor(sorted.length/2)]:0;};
export function summarizePreview(result) {
  const trials=result.edits.map((edit,index)=>{
    const pdf=result.profiles.filter(pdf=>pdf.start>=edit.bytes&&pdf.firstPaint).toSorted((a,b)=>a.firstPaint-b.firstPaint)[0];
    const render=pdf?.renders.find(render=>render.draw===pdf.firstDraw),page=pdf?.pages[0],fingerprint=pdf?.fingerprints.find(row=>row.page===render?.page);
    if(!pdf||!render)return null;
    const finalPdf=result.profiles.find(pdf=>pdf.start>=edit.final&&pdf.start<(result.edits[index+1]?.key??result.reopenStarted)&&pdf.firstPaint);
    return {
      changed:pdf.firstPaint-edit.key,
      settled:Math.max(edit.final,finalPdf?.firstPaint??pdf.firstPaint)-edit.key,
      waitHash:edit.uploadStart-edit.key,
      transfer:edit.compileStart-edit.uploadStart+edit.bytes-edit.compileStart-edit.previewMs,
      compile:edit.previewMs,
      parse:pdf.parsed-pdf.start,
      page:page.end-page.start,
      list:(fingerprint?.start??render.start)-page.end,
      operatorsFonts:fingerprint?fingerprint.end-fingerprint.start:Math.max(0,render.end-render.start-render.wait-render.cpu),
      glyphPaths:pdf.glyphMs,
      canvas:render.cpu+render.copyMs,
      frameSlots:render.wait,
      textBeforePaint:Math.max(0,render.draw-render.end-render.copyMs),
      supersededWork:Math.max(0,pdf.start-edit.bytes),
      bytesToPaint:pdf.firstPaint-edit.bytes,
      pagesBeforePaint:render.loadedBeforeDraw,
      overhead:pdf.firstPaint-edit.key-edit.previewMs,
    };
  }).filter(Boolean);
  const timings=Object.fromEntries(Object.keys(trials[0]??{}).map(key=>[key,median(trials.map(row=>row[key]))]));
  const typing=result.typing.toSorted((a,b)=>a-b);
  return {samples:trials.length,...timings,reopen:result.reopen,typingP95:typing[Math.ceil(typing.length*.95)-1]??0,maxFrameGap:Math.max(0,...result.frameGaps.map(row=>row.gap)),typingSamples:typing.length,visibleUpdatesWhileTyping:result.typingProgress??0,blankFrames:result.blankFrames};
}
