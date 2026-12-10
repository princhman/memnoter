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
