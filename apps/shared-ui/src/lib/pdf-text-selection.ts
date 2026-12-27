import type { PdfAnnotationAnchor } from "./pdf-annotations";
import type { PdfMathReader } from "./pdf-math-reader";
import type { PdfTextQuotePart } from "./pending-pdf-quote";
import type { DocumentSelection, PdfSelectionController } from "textglide";

/** Sent to the `.pdf-viewer` element while its text selection changes, including mid-drag. */
export const PDF_SELECTION_EVENT = "pdfselectionchange";
type PdfGlide = { controller: PdfSelectionController; math: PdfMathReader };
const glides = new WeakMap<Element, PdfGlide>();

export function setPdfGlide(reader: HTMLElement, glide: PdfGlide | null) {
  if (glide) glides.set(reader, glide); else glides.delete(reader);
}

/** Resolves once the selection's formulas are read, or null when they already are. */
export function pdfMathPending(reader: HTMLElement): Promise<void> | null {
  const viewer = reader.closest(".pdf-viewer");
  return viewer && glides.get(viewer)?.math.pending() || null;
}

type PdfTextSource = { id: string; name: string };

/** The quote and highlight cover exactly the outline the reader drew. */
function readGlideSelection(reader: HTMLElement, source: PdfTextSource, selection: DocumentSelection, math: PdfMathReader) {
  // Pages that were never on screen are still loading their text.
  if (selection.incompletePages.length) return null;
  const parts: PdfTextQuotePart[] = [];
  const anchors: PdfAnnotationAnchor[] = [];
  let anchor: DOMRect | undefined;
  for (const slice of selection.pages) {
    const { page, text, rects } = slice;
    // A quote makes one paragraph per line, so blank lines would add empty ones.
    const quote = text.replace(/\n+/g, "\n");
    const regions = rects.flatMap(rect => {
      const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
      const width = Math.min(1, rect.x + rect.width) - x, height = Math.min(1, rect.y + rect.height) - y;
      return width > 0 && height > 0 ? [{ x, y, width, height }] : [];
    });
    if (!quote || !regions.length) continue;
    const x = Math.min(...regions.map(region => region.x)), y = Math.min(...regions.map(region => region.y));
    const content = math.read(slice);
    parts.push({ text: quote, ...content && { content }, source: { documentId: source.id, name: source.name, page, region: { x, y,
      width: Math.min(1 - x, Math.max(...regions.map(region => region.x + region.width)) - x),
      height: Math.min(1 - y, Math.max(...regions.map(region => region.y + region.height)) - y) } } });
    anchors.push({ page, regions });
    if (anchor) continue;
    const bounds = reader.querySelector(`[data-pdf-page="${page}"]`)?.getBoundingClientRect();
    if (!bounds) return null;
    const first = regions.reduce((top, region) => region.y < top.y ? region : top);
    anchor = new DOMRect(bounds.left + first.x * bounds.width, bounds.top + first.y * bounds.height, first.width * bounds.width, first.height * bounds.height);
  }
  return parts.length && anchor ? { parts, anchors, anchor } : null;
}

/** Read rendered text only: canvas pixels, source controls and reader chrome never enter a quote. */
export function readPdfTextSelection(reader: HTMLElement, source: PdfTextSource) {
  const viewer = reader.closest(".pdf-viewer");
  const glide = viewer && glides.get(viewer);
  if (glide) {
    const selection = glide.controller.getSelection();
    return selection && readGlideSelection(reader, source, selection, glide.math);
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const layerFor = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(".textLayer");
  const start = layerFor(range.startContainer), end = layerFor(range.endContainer);
  if (!start || !end || !reader.contains(start) || !reader.contains(end)) return null;
  const parts: PdfTextQuotePart[] = [];
  const anchors: PdfAnnotationAnchor[] = [];
  let anchor: DOMRect | undefined;
  for (const page of reader.querySelectorAll<HTMLElement>("[data-pdf-page]")) {
    const layer = page.querySelector(".textLayer");
    if (!range.intersectsNode(page)) continue;
    if (!layer) return null;
    if (!range.intersectsNode(layer)) continue;
    const bounds = page.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let text = "";
    const rectangles: DOMRect[] = [];
    let previous: DOMRect | undefined;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!range.intersectsNode(node)) continue;
      if (node instanceof HTMLBRElement) { if (text) text += "\n"; continue; }
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent) continue;
      const slice = document.createRange();
      slice.selectNodeContents(node);
      if (range.compareBoundaryPoints(Range.START_TO_START, slice) > 0) slice.setStart(range.startContainer, range.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, slice) < 0) slice.setEnd(range.endContainer, range.endOffset);
      const value = slice.toString();
      if (!value) continue;
      const rects = Array.from(slice.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
      const first = rects[0];
      if (first && previous && text && !/\s$/.test(text) && !/^\s/.test(value)) {
        // Some PDF producers omit EOL hints. Preserve visible line boundaries and word gaps.
        if (Math.abs(first.top - previous.top) > Math.min(first.height, previous.height) * .5) text += "\n";
        else if (first.left - previous.right > Math.min(first.height, previous.height) * .15) text += " ";
      }
      text += value;
      rectangles.push(...rects);
      previous = rects[rects.length - 1] ?? previous;
    }
    text = text.trim();
    if (!text || !rectangles.length) continue;
    const left = Math.max(bounds.left, Math.min(...rectangles.map(rect => rect.left)));
    const top = Math.max(bounds.top, Math.min(...rectangles.map(rect => rect.top)));
    const right = Math.min(bounds.right, Math.max(...rectangles.map(rect => rect.right)));
    const bottom = Math.min(bounds.bottom, Math.max(...rectangles.map(rect => rect.bottom)));
    if (right <= left || bottom <= top) return null;
    const x = (left - bounds.left) / bounds.width, y = (top - bounds.top) / bounds.height;
    parts.push({ text, source: { documentId: source.id, name: source.name, page: Number(page.dataset.pdfPage),
      region: { x, y, width: Math.min(1 - x, (right - left) / bounds.width), height: Math.min(1 - y, (bottom - top) / bounds.height) } } });
    // Preserve individual rendered line fragments rather than filling the
    // whitespace inside the quote's per-page bounding box.
    const regions = rectangles.flatMap(rect => {
      const left = Math.max(bounds.left, rect.left), top = Math.max(bounds.top, rect.top);
      const right = Math.min(bounds.right, rect.right), bottom = Math.min(bounds.bottom, rect.bottom);
      if (right <= left || bottom <= top) return [];
      const x = (left - bounds.left) / bounds.width, y = (top - bounds.top) / bounds.height;
      return [{ x, y, width: Math.min(1 - x, (right - left) / bounds.width), height: Math.min(1 - y, (bottom - top) / bounds.height) }];
    });
    anchors.push({ page: Number(page.dataset.pdfPage), regions });
    anchor ??= rectangles[0];
  }
  return parts.length && anchor ? { parts, anchors, anchor } : null;
}
