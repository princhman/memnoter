import { getDocument, GlobalWorkerOptions, PDFWorker, type PDFDocumentLoadingTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
GlobalWorkerOptions.workerSrc = workerUrl;

/** Separate worker: validation never holds up a visible page or the next preview. */
export class InstantValidation {
  private worker: PDFWorker | undefined;
  private tasks = new Set<PDFDocumentLoadingTask>();
  async matches(instant: Uint8Array, exact: Uint8Array, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    this.worker ??= new PDFWorker();
    const asset = (folder: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, document.baseURI).href;
    const options = { worker: this.worker, disableFontFace: true, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs") };
    const tasks = [instant, exact].map(bytes => getDocument({ ...options, data: bytes.slice() }));
    for (const task of tasks) this.tasks.add(task);
    const abort = () => { for (const task of tasks) void task.destroy().catch(() => {}); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const [a, b] = await Promise.all(tasks.map(task => task.promise));
      if (a.numPages !== b.numPages) return false;
      for (let page = 1; page <= a.numPages; page++) {
        signal.throwIfAborted();
        const texts = await Promise.all([a, b].map(async pdf => {
          const p = await pdf.getPage(page), content = await p.getTextContent();
          return content.items.map(item => "str" in item ? item.str : "").join("").normalize("NFKC").replace(/\s+/g, "");
        }));
        if (texts[0] !== texts[1]) return false;
      }
      return true;
    } finally {
      signal.removeEventListener("abort", abort);
      await Promise.allSettled(tasks.map(task => task.destroy()));
      for (const task of tasks) this.tasks.delete(task);
    }
  }
  dispose() {
    const worker = this.worker;
    this.worker = undefined;
    // PDF.js needs its worker alive until document destruction is acknowledged.
    // Capture this generation so a reopened editor can create its own worker.
    void Promise.allSettled([...this.tasks].map(task => task.destroy())).then(() => worker?.destroy());
  }
}
