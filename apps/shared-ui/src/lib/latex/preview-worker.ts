import { PDFWorker } from "pdfjs-dist";

// A quick close/reopen can reuse the initialized worker. At most one idle
// worker survives, for five seconds; documents are destroyed before release.
let idle: { worker: PDFWorker; timer: ReturnType<typeof setTimeout> } | undefined;
export function acquirePreviewWorker() {
  const retained = idle;
  idle = undefined;
  if (retained) clearTimeout(retained.timer);
  const worker = retained && !retained.worker.destroyed ? retained.worker : new PDFWorker();
  let released = false;
  return {
    worker,
    release() {
      if (released) return;
      released = true;
      if (worker.destroyed) return;
      if (idle) { worker.destroy(); return; }
      idle = { worker, timer: setTimeout(() => { if (idle?.worker === worker) idle = undefined; worker.destroy(); }, 5000) };
    },
  };
}
