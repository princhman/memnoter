import { OPS, type PDFDocumentProxy } from "pdfjs-dist";
import type { DocumentSelection, PageSelectionSlice, PdfSelectionController } from "textglide";
import { renderLatex } from "./latex-render";
import { findPdfFormulas, mathMarkdown, readPdfMathInk, readSelectedMath, type PdfFormula, type PdfQuoteSegment } from "./pdf-math";

/** Finds the formulas of selected pages in the background, so that quoting and copying can write them as TeX. */
export class PdfMathReader {
  private readonly pages = new Map<number, PdfFormula[]>();
  private readonly tex = new Map<string, boolean>();
  private readonly wanted = new Set<number>();
  private working: Promise<void> | null = null;
  private closed = false;
  private readonly pdf: PDFDocumentProxy;
  private readonly controller: PdfSelectionController;

  constructor(pdf: PDFDocumentProxy, controller: PdfSelectionController) {
    this.pdf = pdf;
    this.controller = controller;
  }

  /** Start reading the pages of a selection, dropping any that an earlier one still waited for. */
  prepare(selection: DocumentSelection | null) {
    this.wanted.clear();
    for (const { page } of selection?.pages ?? []) if (!this.pages.has(page)) this.wanted.add(page);
    if (this.wanted.size) this.working ??= this.work().finally(() => { this.working = null; });
  }

  /** Resolves once the selected pages are read, or null when there is nothing to wait for. */
  pending(): Promise<void> | null { return this.working; }

  read(slice: PageSelectionSlice): PdfQuoteSegment[][] | null {
    const formulas = this.pages.get(slice.page), layout = this.controller.getPageLayout(slice.page);
    if (!formulas?.length || !layout) return null;
    try { return readSelectedMath(layout, formulas, slice, this.accepts); } catch (error) {
      // Quoting and copying must still work with the plain text.
      console.warn("Could not write the selected formulas as TeX", error);
      return null;
    }
  }

  /** The clipboard text, or null when the selection has no formulas. */
  copyText(selection: DocumentSelection): string | null {
    let found = false;
    const pages = selection.pages.map(slice => {
      const paragraphs = this.read(slice);
      if (paragraphs) found = true;
      return paragraphs ? mathMarkdown(paragraphs) : slice.text;
    }).filter(Boolean);
    return found ? pages.join("\n\n") : null;
  }

  close() { this.closed = true; this.wanted.clear(); }

  /** A formula that KaTeX cannot draw is better left as plain text. */
  private readonly accepts = (tex: string) => {
    let valid = this.tex.get(tex);
    if (valid === undefined) this.tex.set(tex, valid = !renderLatex(tex).startsWith('<span class="katex-error"'));
    return valid;
  };

  private async work() {
    for (let number = this.next(); number !== undefined && !this.closed; number = this.next()) {
      this.wanted.delete(number);
      try {
        const page = await this.pdf.getPage(number);
        const ink = await readPdfMathInk(page, (await page.getTextContent()).items, OPS);
        const layout = this.controller.getPageLayout(number);
        // Without a layout yet, the next change of the selection asks again.
        if (layout) this.pages.set(number, findPdfFormulas(layout, ink));
      } catch (error) {
        // The page keeps its plain text.
        console.warn("Could not read the formulas of a PDF page", error);
        this.pages.set(number, []);
      }
    }
  }

  private next(): number | undefined { return this.wanted.values().next().value; }
}
