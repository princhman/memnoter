import { getDocument, GlobalWorkerOptions, type PDFWorker } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { fileUrl, isNativeHost, isWebHost } from "./backend";
import { documentPath } from "./documents";
import { acquirePreviewWorker } from "./latex/preview-worker";
import { readNativePdf } from "./native-pdf";
import { readWebFile } from "./web-core/client";
import { appFilePath } from "./web-core/protocol";

GlobalWorkerOptions.workerSrc = workerUrl;

export async function loadPdf(id: string, signal: AbortSignal, worker?: PDFWorker) {
  const source = await pdfSource(id, signal);
  signal.throwIfAborted();
  const asset = (folder: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, document.baseURI).href;
  return getDocument({ ...source, worker, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs") });
}

// The reader owns the loading task. Only a fully opened and cleanly
// destroyed document can return its worker to the shared five-second pool.
export async function loadReaderPdf(id: string, signal: AbortSignal) {
  if (isNativeHost()) return loadPdf(id, signal);
  const lease = acquirePreviewWorker();
  try {
    const task = await loadPdf(id, signal, lease.worker);
    let opened = false;
    void task.promise.then(() => { opened = true; }, () => {});
    let disposal: Promise<void> | undefined;
    async function dispose() {
      const reusable = opened;
      try {
        await task.destroy();
        if (reusable) lease.release();
        else lease.worker.destroy();
      } catch (error) {
        lease.worker.destroy();
        throw error;
      }
    }
    return { promise: task.promise, destroy: () => disposal ??= dispose() };
  } catch (error) {
    lease.worker.destroy();
    throw error;
  }
}

async function pdfSource(id: string, signal: AbortSignal) {
  if (isNativeHost()) return { data: await readNativePdf(id, signal) };
  const path = await documentPath({ id });
  signal.throwIfAborted();
  // PDF.js receives the transferred local bytes without a service-worker
  // fetch stream that could still be pending when the viewer is closed.
  return isWebHost() ? { data: await readWebFile(appFilePath(path)) } : { url: fileUrl(path) };
}

/** Byte-backed previews share the reader assets and worker with stored PDFs. */
export function loadPdfBytes(bytes: Uint8Array, worker?: PDFWorker) {
  const asset = (folder: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, document.baseURI).href;
  return getDocument({ data: bytes.slice(), worker, disableFontFace: true, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs") });
}

/** Opaque at the React boundary: development timing must not enumerate PDF bytes. */
export interface PdfByteSource { read(): Uint8Array }
export function pdfByteSource(bytes: Uint8Array): PdfByteSource { return { read: () => bytes }; }
