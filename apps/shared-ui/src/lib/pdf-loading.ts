import { getDocument, GlobalWorkerOptions, type PDFWorker } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { fileUrl, isNativeHost } from "./backend";
import { documentPath } from "./documents";
import { readNativePdf } from "./native-pdf";

GlobalWorkerOptions.workerSrc = workerUrl;

export async function loadPdf(id: string, signal: AbortSignal) {
  const source = isNativeHost() ? { data: await readNativePdf(id, signal) } : { url: fileUrl(await documentPath({ id })) };
  signal.throwIfAborted();
  const asset = (folder: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, document.baseURI).href;
  return getDocument({ ...source, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs") });
}

/** Byte-backed previews share the reader assets and worker with stored PDFs. */
export function loadPdfBytes(bytes: Uint8Array, worker?: PDFWorker) {
  const asset = (folder: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, document.baseURI).href;
  return getDocument({ data: bytes.slice(), worker, disableFontFace: true, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs") });
}

/** Opaque at the React boundary: development timing must not enumerate PDF bytes. */
export interface PdfByteSource { read(): Uint8Array }
export function pdfByteSource(bytes: Uint8Array): PdfByteSource { return { read: () => bytes }; }
