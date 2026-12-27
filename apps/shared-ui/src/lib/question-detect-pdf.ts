// Runs question detection on an open PDF and renders the crops it proposes.
// Parsing happens in the pdf.js worker; pages are handled one at a time so the
// window stays responsive.
import { OPS, type PDFDocumentProxy } from "pdfjs-dist";
import { detectQuestionLabels, type PageWords } from "./question-detect.ts";
import { pageWords, readPageWords, type TextItem } from "./question-detect-words.ts";
import { draftQuestions, type CropBox, type DraftNode } from "./question-detect-draft.ts";
import { answerSpace, clearCut, contentSpans, Ink, pageGraphics, invisibleFonts, type AnswerSpace, type Graphic } from "./question-detect-space.ts";
import { cropPdfCanvas } from "./pdf-quote";
import type { CropDraft } from "./question-bank";

export type DetectedCrop = Omit<CropDraft, "sourcePdfFileId">;
export type Detection = { questions: DraftNode[]; skipped: number; pageCount: number; crops: Map<string, DetectedCrop[]> };

/** The parts of a crop that hold printed content: answer space and blank paper are left out. */
function contentRegions(canvas: HTMLCanvasElement, { x, y, width, height }: CropBox["rect"], space: AnswerSpace) {
  const context = canvas.getContext("2d")!;
  const left = Math.floor(x * canvas.width), w = Math.max(1, Math.floor(width * canvas.width));
  const isDark = (pixels: Uint8ClampedArray, i: number) => pixels[i] + pixels[i + 1] + pixels[i + 2] < 600;
  // Text positions only estimate how far letters reach, so closely set lines need the page's own pixels.
  const reach = Math.round(canvas.height * 0.004);
  const cutAt = (at: number) => {
    const first = at - reach - 1;
    const { data: band } = context.getImageData(left, first, w, 2 * reach + 2);
    return clearCut(row => {
      if (row < 0 || row >= canvas.height) return false;
      for (let column = 0; column < w; column++) if (isDark(band, ((row - first) * w + column) * 4)) return true;
      return false;
    }, at, reach);
  };
  const top = Math.max(0, cutAt(Math.floor(y * canvas.height)));
  const h = Math.max(1, Math.min(canvas.height, cutAt(Math.floor((y + height) * canvas.height))) - top);
  const { data } = context.getImageData(left, top, w, h);
  const dark = (i: number) => isDark(data, i);
  const rows = new Uint8Array(h);
  // Paint over the answer space, noting which rows only had that; marks labels are noted apart.
  const erase = (boxes: AnswerSpace["hidden"], visit: (row: number, i: number) => void) => {
    for (const [x0, y0, x1, y1] of boxes) {
      const from = Math.max(0, Math.floor(y0 * canvas.height) - top - 2), to = Math.min(h, Math.ceil(y1 * canvas.height) - top + 2);
      const first = Math.max(0, Math.floor(x0 * canvas.width) - left - 2), end = Math.min(w, Math.ceil(x1 * canvas.width) - left + 2);
      for (let row = from; row < to; row++) for (let column = first; column < end; column++) visit(row, (row * w + column) * 4);
    }
  };
  const paint = (_: number, i: number) => { data[i] = data[i + 1] = data[i + 2] = 255; };
  erase(space.ignored, paint);
  const inked: boolean[] = [];
  for (let row = 0; row < h; row++) for (let column = 0; column < w && !inked[row]; column++) inked[row] = dark((row * w + column) * 4);
  erase(space.hidden, paint);
  const marked = new Uint8Array(h);
  erase(space.weak, (row, i) => { if (dark(i)) { marked[row] = 1; data[i] = data[i + 1] = data[i + 2] = 255; } });
  for (let row = 0; row < h; row++) {
    let content = false;
    for (let column = 0; column < w && !content; column++) content = dark((row * w + column) * 4);
    rows[row] = content ? Ink.Content : marked[row] ? Ink.Weak : inked[row] ? Ink.Answer : Ink.Blank;
  }
  const spans = contentSpans(rows as Uint8Array & ArrayLike<Ink>, canvas.height);
  const margin = Math.round(canvas.width / 100);
  return spans.map(([first, end]) => {
    // The margin never reaches back into the answer space just cut off.
    let from = first, to = end;
    while (from > 0 && first - from < margin && rows[from - 1] === Ink.Blank) from--;
    while (to < h && to - end < margin && rows[to] === Ink.Blank) to++;
    // Start at the printed text, so an indented part's crop has no blank strip in front.
    let ink = w;
    for (let row = first; row < end; row++) {
      for (let column = 0; column < ink; column++) if (dark((row * w + column) * 4)) { ink = column; break; }
    }
    const cut = ink === w ? 0 : Math.max(0, ink - margin);
    return { x: (left + cut) / canvas.width, y: (top + from) / canvas.height, width: Math.max(1, w - cut) / canvas.width,
      height: Math.min((to - from) / canvas.height, 1 - (top + from) / canvas.height) };
  });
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

  const rendered = new Map<string, DetectedCrop[][]>();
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
    const view = page.getViewport({ scale: 1 });
    // Pen annotations are handwriting wherever they fall in the answer space.
    const ink: Graphic[] = (await page.getAnnotations()).filter(a => a.subtype === "Ink").map(a => {
      const [x0, y0, x1, y1] = view.convertToViewportRectangle(a.rect);
      return { straight: false, image: false, pen: true, box: [Math.min(x0, x1) / view.width, Math.min(y0, y1) / view.height, Math.max(x0, x1) / view.width, Math.max(y0, y1) / view.height] };
    });
    const list = await page.getOperatorList();
    const graphics = pageGraphics(list.fnArray, list.argsArray, OPS, view).concat(ink);
    // What a scanner read from handwriting is not printed text.
    const unseen = graphics.some(g => g.pen) ? invisibleFonts(list.fnArray, list.argsArray, OPS) : new Set<string>();
    const text = !unseen.size ? words[pageIndex].words : pageWords(
      (await page.getTextContent()).items.filter(item => "str" in item && !unseen.has(item.fontName)) as TextItem[], view, () => false).words;
    const space = answerSpace(text, graphics);
    const rotation = (((page.rotate % 360) + 360) % 360) as CropDraft["rotation"];
    for (const { id, order, box } of wanted.filter(w => w.box.pageIndex === pageIndex)) {
      const parts: DetectedCrop[] = [];
      for (const region of contentRegions(canvas, box.rect, space)) {
        const blob = await cropPdfCanvas(canvas, region);
        const header = new DataView(await blob.arrayBuffer());
        parts.push({ pageIndex, rect: [region.x, region.y, region.width, region.height], rotation,
          pixelSize: [header.getUint32(16), header.getUint32(20)], blob, url: "" });
      }
      const list = rendered.get(id) ?? [];
      list[order] = parts;
      rendered.set(id, list);
    }
    canvas.width = canvas.height = 0;
  }
  signal.throwIfAborted();
  const crops = new Map([...rendered].map(([id, list]) => [id, list.flat().map(crop => ({ ...crop, url: URL.createObjectURL(crop.blob) }))]));
  // A label whose region held nothing but answer space has nothing to add.
  const kept = (nodes: DraftNode[]): DraftNode[] => nodes.flatMap(node => {
    node.children = kept(node.children);
    return crops.get(node.id)?.length || node.children.length ? [node] : [];
  });
  return { questions: kept(questions), skipped, pageCount: pdf.numPages, crops };
}
