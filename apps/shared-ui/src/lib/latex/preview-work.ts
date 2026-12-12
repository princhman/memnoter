let typingUntil = 0;
export function notePreviewInput() { typingUntil = performance.now() + 120; }
// Selection layout uses tiny batches during input and catches up after a pause.
export function previewTextChunkSize() { return performance.now() < typingUntil ? 4 : 64; }

// Share selection layout across pages so two visible pages cannot consume
// two text batches in the same animation frame.
const continuations: (() => void)[] = [];
let scheduled = false;
export function schedulePreviewWork(work: () => void) {
  continuations.push(work);
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(function next() {
    continuations.shift()?.();
    if (continuations.length) requestAnimationFrame(next);
    else scheduled = false;
  });
}

// A spread can have two live pages. Stagger their canvas continuations so
// both PDF.js drawing batches cannot occupy the same input frame.
const renderContinuations: (() => void)[] = [];
let renderScheduled = false;
export function schedulePreviewRender(work: () => void) {
  renderContinuations.push(work);
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(function next() {
    // Paint the editor first. PDF.js resumes in a task after this frame,
    // rather than drawing before the input frame reaches the compositor.
    setTimeout(() => {
      renderContinuations.shift()?.();
      if (renderContinuations.length) requestAnimationFrame(next);
      else renderScheduled = false;
    }, 0);
  });
}
