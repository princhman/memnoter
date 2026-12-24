// Runs question detection on an open PDF and renders the crops it proposes.
// Parsing happens in the pdf.js worker; pages are handled one at a time so the
// window stays responsive.
import type { PDFDocumentProxy } from "pdfjs-dist";
import { detectQuestionLabels, type PageWords } from "./question-detect.ts";
import { readPageWords } from "./question-detect-words.ts";
import { draftQuestions, type CropBox, type DraftNode } from "./question-detect-draft.ts";
import { cropPdfCanvas } from "./pdf-quote";
import type { CropDraft } from "./question-bank";

export type DetectedCrop = Omit<CropDraft, "sourcePdfFileId">;
export type Detection = { questions: DraftNode[]; skipped: number; pageCount: number; crops: Map<string, DetectedCrop[]> };

/** The rows of a crop that have ink, so trailing blank space is left out. */
function inkBounds(canvas: HTMLCanvasElement, { x, y, width, height }: CropBox["rect"]) {
  const left = Math.floor(x * canvas.width), top = Math.floor(y * canvas.height);
  const w = Math.max(1, Math.floor(width * canvas.width)), h = Math.max(1, Math.floor(height * canvas.height));
  const { data } = canvas.getContext("2d")!.getImageData(left, top, w, h);
  const inked = (row: number) => {
    for (let column = 0; column < w; column++) {
      const i = (row * w + column) * 4;
      if (data[i] + data[i + 1] + data[i + 2] < 600) return true;
    }
    return false;
  };
  let first = 0, last = h - 1;
  while (first < h && !inked(first)) first++;
  if (first === h) return null;
  while (!inked(last)) last--;
  const margin = Math.round(canvas.width / 100);
  const from = Math.max(0, first - margin), to = Math.min(h, last + 1 + margin);
  return { x, y: (top + from) / canvas.height, width, height: Math.min((to - from) / canvas.height, 1 - (top + from) / canvas.height) };
}

export async function detectPdfQuestions(pdf: PDFDocumentProxy, signal: AbortSignal, onPage: (page: number, of: number) => void): Promise<Detection> {
  const words: PageWords[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    signal.throwIfAborted();
    onPage(number, pdf.numPages);
    words.push(await readPageWords(await pdf.getPage(number)));
  }
  signal.throwIfAborted();
  const { questions, skipped } = draftQuestions(detectQuestionLabels(words));

  const wanted: { id: string; order: number; box: CropBox }[] = [];
  const visit = (node: DraftNode) => {
    node.boxes.forEach((box, order) => wanted.push({ id: node.id, order, box }));
    node.children.forEach(visit);
  };
  questions.forEach(visit);

  const rendered = new Map<string, (DetectedCrop | undefined)[]>();
  const pageIndexes = [...new Set(wanted.map(w => w.box.pageIndex))].sort((a, b) => a - b);
  for (const pageIndex of pageIndexes) {
    signal.throwIfAborted();
    onPage(pageIndex + 1, pdf.numPages);
    const page = await pdf.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: Math.min(2, 1600 / page.getViewport({ scale: 1 }).width) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    const rotation = (((page.rotate % 360) + 360) % 360) as CropDraft["rotation"];
    for (const { id, order, box } of wanted.filter(w => w.box.pageIndex === pageIndex)) {
      const region = inkBounds(canvas, box.rect);
      if (!region) continue;
      const blob = await cropPdfCanvas(canvas, region);
      const header = new DataView(await blob.arrayBuffer());
      const list = rendered.get(id) ?? [];
      list[order] = { pageIndex, rect: [region.x, region.y, region.width, region.height], rotation,
        pixelSize: [header.getUint32(16), header.getUint32(20)], blob, url: "" };
      rendered.set(id, list);
    }
    canvas.width = canvas.height = 0;
  }
  signal.throwIfAborted();
  const crops = new Map([...rendered].map(([id, list]) => [id, list.filter(crop => !!crop)
    .map(crop => ({ ...crop, url: URL.createObjectURL(crop.blob) }))]));
  return { questions, skipped, pageCount: pdf.numPages, crops };
}
