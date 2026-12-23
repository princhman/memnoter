import { useEffect, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { buildPageLayoutFromTextContent, createPdfSelection, type PdfSelectionController } from "textglide";
import "textglide/styles.css";
import { PdfMathReader } from "./pdf-math-reader";
import { PDF_SELECTION_EVENT, setPdfGlide } from "./pdf-text-selection";

/**
 * Selects PDF text by character position instead of through the browser, so a
 * drag stays in its column and paints one outline. Pages register themselves
 * once drawn; `readPdfTextSelection` reads the result.
 */
export function usePdfGlide({ pdf, root, viewport, enabled, ignores }: {
  pdf: PDFDocumentProxy | null;
  root: RefObject<HTMLElement | null>;
  viewport: RefObject<HTMLElement | null>;
  enabled: boolean;
  /** True while another tool owns the pointer. */
  ignores: () => boolean;
}) {
  const [glide, setGlide] = useState<PdfSelectionController | null>(null);
  const latestIgnores = useRef(ignores);
  latestIgnores.current = ignores;
  useEffect(() => {
    const reader = root.current, scroller = viewport.current;
    if (!enabled || !pdf || !reader || !scroller) return;
    const controller = createPdfSelection({
      scroller,
      pageCount: pdf.numPages,
      async loadPageLayout(number) {
        const page = await pdf.getPage(number);
        return buildPageLayoutFromTextContent(number, await page.getTextContent(), page.getViewport({ scale: 1 }));
      },
      shouldIgnoreTarget: target => latestIgnores.current() ||
        target instanceof Element && !!target.closest(".pdf-floating-menu"),
      onChange: selection => {
        math.prepare(selection);
        reader.dispatchEvent(new Event(PDF_SELECTION_EVENT));
      },
      copyText: selection => math.copyText(selection),
    });
    const math = new PdfMathReader(pdf, controller);
    // Selecting elsewhere, or clearing the browser's selection, ends this one too.
    const follow = () => {
      const selection = controller.getSelection();
      if (!selection || selection.isDragging) return;
      const anchor = window.getSelection()?.anchorNode;
      if (!anchor || !scroller.contains(anchor)) controller.clear();
    };
    document.addEventListener("selectionchange", follow);
    setPdfGlide(reader, { controller, math });
    setGlide(controller);
    return () => {
      document.removeEventListener("selectionchange", follow);
      setPdfGlide(reader, null);
      setGlide(null);
      math.close();
      controller.destroy();
    };
  }, [pdf, enabled, root, viewport]);
  return glide;
}
