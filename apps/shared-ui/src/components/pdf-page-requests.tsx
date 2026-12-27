import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { Button } from "./ui/button";

export function usePdfPageRequests(pdf: PDFDocumentProxy | null, active: number[], deferUntilPaint = false) {
  const [pages, setPages] = useState<(PDFPageProxy | undefined)[]>([]);
  const [failed, setFailed] = useState<Set<number>>(new Set());
  const requested = useRef(new Set<number>());
  const resetPages = useCallback((first?: PDFPageProxy, count = 0, firstIndex = 0) => {
    requested.current = new Set(first ? [firstIndex] : []);
    setFailed(new Set());
    setPages(Array.from({ length: count }, (_, index) => index === firstIndex ? first : undefined));
  }, []);

  const request = useCallback((index: number) => {
    const session = requested.current;
    if (!pdf || index >= pdf.numPages || session.has(index)) return;
    session.add(index);
    void pdf.getPage(index + 1).then(page => {
      if (session !== requested.current) return;
      setPages(previous => {
        const next = previous.slice();
        next[index] = page;
        return next;
      });
    }).catch(() => {
      if (session === requested.current) setFailed(previous => new Set(previous).add(index));
    });
  }, [pdf]);

  useEffect(() => {
    // The LaTeX preview gives an available visible page priority until paint.
    if (deferUntilPaint && active.some(index => pages[index])) return;
    for (const index of active) request(index);
  }, [active, request, pages, deferUntilPaint]);

  const retry = useCallback((index: number) => {
    requested.current.delete(index);
    setFailed(previous => {
      const next = new Set(previous);
      next.delete(index);
      return next;
    });
    request(index);
  }, [request]);
  return { pages, resetPages, failed, retry };
}

export function PdfPageFailure({ page, retry }: { page: number; retry: (index: number) => void }) {
  return <div role="alert" className="absolute inset-x-0 top-4 z-20 flex items-center justify-center gap-2 bg-background p-2 text-sm text-foreground">
    Could not load page {page}.
    <Button size="xs" variant="outline" onClick={() => retry(page - 1)}>Retry page</Button>
  </div>;
}
