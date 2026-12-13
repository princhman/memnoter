import { getDocument, GlobalWorkerOptions, type PDFWorker } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { fileUrl, isNativeHost, isWebHost } from "./backend";
import { documentPath } from "./documents";
import { readNativePdf } from "./native-pdf";
import { readWebFile } from "./web-core/client";
import { appFilePath } from "./web-core/protocol";

GlobalWorkerOptions.workerSrc = workerUrl;

export async function loadPdf(id: string, signal: AbortSignal) {
  const source = await pdfSource(id, signal);
  signal.throwIfAborted();
  const asset = (folder: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, document.baseURI).href;
  return getDocument({ ...source, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs") });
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
