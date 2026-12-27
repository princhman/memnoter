import type { PDFDocumentProxy } from "pdfjs-dist";

// Search offsets are page-local. Keep an empty slot for an unreadable page
// so all subsequent matches still navigate to the correct page.
export async function readPdfSearchText(pdf: PDFDocumentProxy, cancelled: () => boolean) {
  const texts: string[] = [];
  let failed = 0;
  for (let page = 1; page <= pdf.numPages; page++) {
    if (cancelled()) return null;
    try {
      const content = await (await pdf.getPage(page)).getTextContent();
      texts.push(content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join(""));
    } catch {
      texts.push("");
      failed++;
    }
  }
  return cancelled() ? null : { texts, failed };
}
