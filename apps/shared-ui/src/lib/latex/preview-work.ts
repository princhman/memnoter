// PDF.js yields within a page. Share those continuations across pages so two
// visible pages cannot consume two canvas budgets in the same animation frame.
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
