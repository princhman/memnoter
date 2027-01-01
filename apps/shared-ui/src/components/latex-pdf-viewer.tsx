import { PdfPageFailure, usePdfPageRequests } from "./pdf-page-requests";
import { acquirePreviewWorker } from "@/lib/latex/preview-worker";
import { previewPageFingerprint } from "@/lib/latex/page-fingerprint";
import { previewTextChunkSize, schedulePreviewWork, schedulePreviewRender } from "@/lib/latex/preview-work";
import { usePdfFind, PdfFindHighlights } from "./pdf-find";
import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { acceptsPdfShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import { loadPdfBytes, type PdfByteSource } from "@/lib/pdf-loading";
import "pdfjs-dist/web/pdf_viewer.css";
import { readPdfView, visiblePages } from "@/lib/pdf-state";
import { pdfPageRequest } from "@/lib/pdf-pane";
import { usePdfZoom } from "./use-pdf-zoom";
import { useSelector } from "@tanstack/react-store";

const PAGE_GAP = 16;
type Size = { width: number; height: number };
type PreviewLoading = ReturnType<typeof loadPdfBytes>;

// Keep this callback outside the viewer's render scope. Its PDF changes after
// the source changes; sharing a closure scope with source-keyed callbacks can
// retain a chain of previous render scopes and their documents in WebKit.
function usePreviewRendered(pdf: PDFDocumentProxy | null, current: { current: PreviewLoading | null }, displayed: { current: PreviewLoading | null }, presented: (loading: PreviewLoading) => void) {
  return useCallback(() => {
    const loading = pdf?.loadingTask;
    if (!loading || loading !== current.current) return;
    const previous = displayed.current;
    if (previous === loading) return;
    displayed.current = loading;
    requestAnimationFrame(() => setTimeout(() => {
      if (previous) void previous.destroy();
      if (current.current === loading) presented(loading);
    }, 0));
  }, [pdf, current, displayed, presented]);
}

// Memoized: scrolling re-renders the viewer, but a page only redraws when it
// arrives, the zoom changes, or it enters or leaves the render window.
const PdfPage = memo(function PdfPage({ retryPage, page, pageNumber, width, height, zoom, active, find, highlight, onRendered }: {
  retryPage?: (index: number) => void;
  onRendered: () => void;
  highlight?: Preview["highlight"];
  find: ReturnType<typeof usePdfFind>;
  page?: PDFPageProxy;
  pageNumber: number;
  width: number;
  height: number;
  zoom: number;
  active: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const staging = useRef<HTMLCanvasElement | null>(null);
  const painted = useRef<{ fingerprint: string; zoom: number } | null>(null);
  const text = useRef<HTMLDivElement>(null);
  const textVersion = useRef<{ fingerprint: string; zoom: number } | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState<{ page: PDFPageProxy; zoom: number } | null>(null);
  const findMatches = useMemo(() => find.matches.filter(match => match.page === pageNumber), [find.matches, pageNumber]);
  useLayoutEffect(() => {
    if (active && surface.current && !canvas.current) {
      canvas.current = document.createElement("canvas");
      canvas.current.className = "absolute inset-0 size-full";
      surface.current.replaceChildren(canvas.current);
    }
    const target = canvas.current;
    const layer = text.current;
    if (!active || !page || !target || !layer) return;
    let disposed = false;
    setReady(null); setError("");
    let render: ReturnType<PDFPageProxy["render"]> | undefined;
    let textLayer: TextLayer | undefined;
    let bitmap: HTMLCanvasElement | undefined;
    const draw = async () => {
      const fingerprint = await previewPageFingerprint(page);
      if (disposed) return;
      const reuse = !!fingerprint && painted.current?.fingerprint === fingerprint && painted.current.zoom === zoom && target.width > 0;
      if (reuse) {
        onRendered();
        if (textVersion.current?.fingerprint === fingerprint && textVersion.current.zoom === zoom) {
          setReady({ page, zoom });
          return;
        }
      }
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: zoom });
      // Keep displayed pixels until the replacement is complete, including zoom.
      if (!reuse) {
        bitmap = staging.current ??= document.createElement("canvas");
        const bitmapWidth = Math.ceil(viewport.width * ratio), bitmapHeight = Math.ceil(viewport.height * ratio);
        if (bitmap.width !== bitmapWidth) bitmap.width = bitmapWidth;
        if (bitmap.height !== bitmapHeight) bitmap.height = bitmapHeight;
        bitmap.getContext("2d", { alpha: false, willReadFrequently: true })?.clearRect(0, 0, bitmap.width, bitmap.height);
        render = page.render({ canvas: bitmap, viewport, transform: [ratio, 0, 0, ratio, 0, 0], useRequestAnimationFrame: false });
        render.onContinue = schedulePreviewRender;
      }
      const renderText = () => {
        layer.replaceChildren();
        const source = page.streamTextContent();
        const textSource = source.pipeThrough(new TransformStream({
          async transform(chunk: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>, controller) {
            for (let index = 0; index < chunk.items.length;) {
              const length = previewTextChunkSize();
              await new Promise<void>(resolve => schedulePreviewWork(resolve));
              if (disposed) return;
              controller.enqueue({ ...chunk, items: chunk.items.slice(index, index + length) });
              index += length;
            }
          },
        }));
        textLayer = new TextLayer({ textContentSource: textSource, container: layer, viewport });
        return textLayer.render().then(() => {
          if (disposed) return;
          textVersion.current = fingerprint ? { fingerprint, zoom } : null;
          setReady({ page, zoom });
        });
      };
      await render?.promise;
      if (disposed) return;
      if (!reuse && bitmap) {
        // Present the completed backing store atomically. Copying a Retina
        // bitmap through drawImage can stall WebKit's main thread for 80 ms.
        bitmap.className = target.className;
        surface.current?.replaceChildren(bitmap);
        canvas.current = bitmap;
        staging.current = target;
        painted.current = fingerprint ? { fingerprint, zoom } : null;
        onRendered();
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      if (!disposed) await renderText();
    };
    void draw().catch(error => { if (!disposed) setError(String(error)); });
    return () => { disposed = true; render?.cancel(); textLayer?.cancel(); };
  }, [page, zoom, active, onRendered]);
  useLayoutEffect(() => () => {
    painted.current = null;
    textVersion.current = null;
    for (const ref of [canvas, staging]) {
      if (ref.current) ref.current.width = ref.current.height = 0;
      ref.current = null;
    }
  }, [active]);
  return <div data-pdf-page={pageNumber} className="pdf-page relative shrink-0 bg-white shadow-sm" style={{ width, height, "--scale-factor": zoom, "--total-scale-factor": zoom * (page?.userUnit ?? 1) } as React.CSSProperties}>
    {active && <><div ref={surface} className="pdf-canvas-surface absolute inset-0 size-full" /><div ref={text} className="textLayer" /></>}
    {active && <PdfFindHighlights layer={text} matches={findMatches} selected={find.selected} ready={ready} />}
    {highlight && <div className="pointer-events-none absolute z-20 bg-primary/20 ring-2 ring-primary" style={{ left: `${highlight.x * 100}%`, top: `${highlight.y * 100}%`, width: `${highlight.width * 100}%`, height: `${highlight.height * 100}%` }} />}
    {retryPage && <PdfPageFailure page={pageNumber} retry={retryPage} />}
    {error && <p role="alert" className="relative bg-background p-2 text-sm text-destructive">{error}</p>}
  </div>;
});

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

type Preview = {
  source: PdfByteSource;
  provisional?: boolean;
  onPresented?: (source: PdfByteSource) => void;
  zoom?: number;
  onZoom?: (value: number) => void;
  onPageWidth?: (width: number) => void;
  onPoint?: (point: { page: number; x: number; y: number }) => void;
  highlight?: { page: number; x: number; y: number; width: number; height: number };
};

export function LatexPdfPreview({ id, ...preview }: Preview & { id: string }) {
  const root = useRef<HTMLDivElement>(null);
  const sourceTap = useRef<{ x: number; y: number; start: number; up: number; moved: boolean } | null>(null);
  const [saved] = useState(() => readPdfView(id));
  const [zoom, setZoom] = useState(preview.zoom ?? saved.zoom);
  useEffect(() => { if (preview.zoom !== undefined) setZoom(preview.zoom); }, [preview.zoom]);
  const content = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const loadedPdf = useRef(pdf);
  loadedPdf.current = pdf;
  // Pages load as they come into view; until then they take page one's size.
  const [base, setBase] = useState<Size>({ width: 612, height: 792 });
  const [active, setActive] = useState<number[]>([]);
  const [error, setError] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const frame = useRef(0);
  const shownPage = useRef(saved.page);
  const pageJump = useRef<{ page: number; scrollTop: number } | null>(null);

  const byteWorker = useRef<ReturnType<typeof acquirePreviewWorker> | null>(null);
  const previewLoading = useRef<ReturnType<typeof loadPdfBytes> | null>(null);
  const displayedPreview = useRef<ReturnType<typeof loadPdfBytes> | null>(null);
  useEffect(() => () => {
    const worker = byteWorker.current;
    const tasks = new Set([previewLoading.current, displayedPreview.current]);
    byteWorker.current = null; previewLoading.current = null; displayedPreview.current = null;
    // PDF.js must receive the document termination acknowledgements before its
    // shared worker is stopped; terminating the worker first strands destroy().
    void Promise.allSettled([...tasks].map(task => task?.destroy())).finally(() => worker?.release());
  }, []);
  const [presentedPreview, setPresentedPreview] = useState<PreviewLoading | null>(null);
  const { pages, resetPages, failed, retry } = usePdfPageRequests(pdf, active, presentedPreview !== pdf?.loadingTask);
  const previewRendered = usePreviewRendered(pdf, previewLoading, displayedPreview, setPresentedPreview);
  const previewSources = useRef(new WeakMap<PreviewLoading, PdfByteSource>());
  const onPreviewPresented = preview.onPresented;
  useEffect(() => {
    const source = presentedPreview && previewSources.current.get(presentedPreview);
    if (source) onPreviewPresented?.(source);
  }, [presentedPreview, onPreviewPresented]);
  useEffect(() => {
    // A final pass can reuse an already accepted byte source. Changing its
    // authority alone must not reload a painted document.
    if (!preview.provisional && loadedPdf.current && previewSources.current.get(loadedPdf.current.loadingTask) === preview.source) return;
    setError("");
    let disposed = false;
    let loading: PreviewLoading | undefined;
    void (async () => {
      if (!byteWorker.current) byteWorker.current = acquirePreviewWorker();
      loading = loadPdfBytes(preview.source.read(), byteWorker.current.worker);
      previewSources.current.set(loading, preview.source);
      const loaded = await loading.promise;
      if (disposed) { void loading.destroy(); return; }
      // A provisional PDF without the current reading page cannot replace the
      // displayed document. Keep that page until authoritative settlement.
      if (preview.provisional && restored.current && loadedPdf.current && loaded.numPages < shownPage.current) { void loading.destroy(); return; }
      // A refresh must not reload the entire history of pages visited. Start
      // with the reading position; all other page proxies remain lazy.
      const firstIndex = Math.min(shownPage.current - 1, loaded.numPages - 1);
      const first = await loaded.getPage(firstIndex + 1);
      const previousLoading = previewLoading.current;
      if (disposed) { void loading.destroy(); return; }
      previewLoading.current = loading;
      const viewport = first.getViewport({ scale: 1 });
      preview.onPageWidth?.(viewport.width);
      if (!restored.current) setBase({ width: viewport.width, height: viewport.height });
      resetPages(first, loaded.numPages, firstIndex);
      loadedPdf.current = loaded;
      setPdf(loaded);
      // A displayed document survives until the replacement bitmap is ready.
      // Superseded loads that never reached the screen can retire immediately.
      if (previousLoading && previousLoading !== displayedPreview.current) void previousLoading.destroy();
    })().catch(error => { if (!disposed) setError(error instanceof Error ? error.message : String(error)); });
    return () => { disposed = true; if (previewLoading.current !== loading) void loading?.destroy(); };
  }, [id, preview.source, preview.provisional]);

  const knownSizes = useRef<Size[]>([]);
  const sizes = useMemo(() => pages.map((page, index) => {
    if (page) {
      const viewport = page.getViewport({ scale: 1 });
      knownSizes.current[index] = { width: viewport.width, height: viewport.height };
    }
    const size = knownSizes.current[index] ?? base;
    return { width: size.width * zoom, height: size.height * zoom };
  }), [pages, zoom, base]);
  const heights = useMemo(() => sizes.map(size => size.height + PAGE_GAP), [sizes]);
  const latestHeights = useRef(heights);
  latestHeights.current = heights;

  const priorHeights = useRef(heights);
  useLayoutEffect(() => {
    const old = priorHeights.current;
    priorHeights.current = heights;
    const element = container.current;
    if (!element || !old.length || zoomAnchor.current) return;
    let top = 0, nextTop = 0;
    for (let index = 0; index < Math.min(old.length, heights.length); index++) {
      if (top + old[index] > element.scrollTop) {
        element.scrollTop = nextTop + (element.scrollTop - top) * heights[index] / old[index];
        break;
      }
      top += old[index]; nextTop += heights[index];
    }
  }, [heights]);

  // Reads the scroll position at most once a frame, and only sets state when
  // the render window or the page number actually changes.
  function measure() {
    const element = container.current;
    if (!element || pinchActive.current) return;
    const rows = latestHeights.current;
    if (!rows.length) return;
    const next = visiblePages(rows, element.scrollTop, element.clientHeight, 0);
    setActive(previous => sameList(previous, next) ? previous : next);
    let offset = 0; let page = 1;
    for (let i = 0; i < rows.length; i++) { if (offset > element.scrollTop + 1) break; page = i + 1; offset += rows[i]; }
    const requested = pageJump.current;
    if (requested && Math.abs(requested.scrollTop - element.scrollTop) < 1) page = requested.page;
    else pageJump.current = null;
    shownPage.current = page;
  }
  function scheduleMeasure() {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => { frame.current = 0; measure(); });
  }
  useEffect(() => () => { cancelAnimationFrame(frame.current); frame.current = 0; }, []);

  function jump(page: number) {
    const element = container.current;
    if (!element) return;
    const top = latestHeights.current.slice(0, page - 1).reduce((sum, value) => sum + value, 0);
    element.scrollTop = top;
    // Keep the requested page active even when it can't align to the top.
    pageJump.current = { page, scrollTop: element.scrollTop };
    measure();
  }
  const find = usePdfFind(pdf, root, true, jump);
  useLayoutEffect(() => {
    if (pages.length && !restored.current) {
      restored.current = true;
      jump(Math.min(saved.page, pages.length));
    }
    const element = container.current;
    if (!element) return;
    measure();
    const observer = new ResizeObserver(scheduleMeasure); observer.observe(element);
    return () => observer.disconnect();
    // Re-measure when the layout changes size, not on every page arrival.
  }, [pages.length, zoom]);
  useLayoutEffect(() => {
    // Lazy page loads can replace estimated sizes above the destination.
    // Realign the jump while the reader is still at its last scroll position.
    const target = pageJump.current;
    const element = container.current;
    if (!target || !element) return;
    const top = Math.min(target.scrollTop, element.scrollHeight - element.clientHeight);
    if (Math.abs(top - element.scrollTop) < 1) jump(target.page);
  }, [heights]);
  useLayoutEffect(() => {
    const destination = preview.highlight, element = container.current;
    const size = destination && sizes[destination.page - 1];
    if (!destination || !element || !size || !pdf) return;
    // The viewport owns navigation and activates lazy pages at the destination.
    const top = heights.slice(0, destination.page - 1).reduce((sum, height) => sum + height, 0);
    element.scrollTop = top + (destination.y + destination.height / 2) * size.height - element.clientHeight / 2;
    const left = destination.x * size.width, width = destination.width * size.width;
    element.scrollLeft = width > element.clientWidth ? left - 16 : left + width / 2 - element.clientWidth / 2;
    pageJump.current = { page: destination.page, scrollTop: element.scrollTop };
    measure();
  }, [preview.highlight, pdf, sizes]);
  const { zoomValue, zoomAnchor, changeZoom, pinching, pinchActive, finishPinch } = usePdfZoom({
    container, content, zoom, enabled: !error, measure,
    onZoom(value) {
      setZoom(value);
      preview.onZoom?.(value);
    },
  });
  useEffect(() => {
    const reader = content.current;
    const viewport = container.current;
    if (!reader || !viewport) return;
    const clear = () => {
      const selection = window.getSelection();
      if (selection?.anchorNode && reader.contains(selection.anchorNode)) selection.removeAllRanges();
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
    window.addEventListener("keydown", key);
    viewport.addEventListener("pointercancel", clear);
    let width = viewport.clientWidth, height = viewport.clientHeight;
    const resize = new ResizeObserver(() => {
      if (width !== viewport.clientWidth || height !== viewport.clientHeight) {
        width = viewport.clientWidth; height = viewport.clientHeight; clear();
      }
    });
    resize.observe(viewport);
    return () => {
      clear();
      resize.disconnect();
      window.removeEventListener("keydown", key);
      viewport.removeEventListener("pointercancel", clear);
    };
  }, [id, pinching, zoom, error]);
  const pageRequest = useSelector(pdfPageRequest, state => state);
  useEffect(() => {
    if (pageRequest?.id === id && pages.length) { jump(Math.max(1, Math.min(pages.length, pageRequest.page))); pdfPageRequest.setState(() => null); }
  }, [pageRequest, id, pages.length]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (matchesShortcut(event, action("pdf.zoom-in").keys) || matchesShortcut(event, action("pdf.zoom-out").keys)) {
        // Leave note-editor zoom/movement keys to the editor beside the PDF.
        if (!acceptsPdfShortcut(event, [root.current, document.getElementById("pdf-toolbar")])) return;
        const delta = matchesShortcut(event, action("pdf.zoom-in").keys) ? 0.1 : -0.1;
        event.preventDefault(); event.stopPropagation(); changeZoom((finishPinch.current?.() ?? zoomValue.current) + delta);
      }
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [changeZoom]);
  const activeSet = useMemo(() => new Set(active), [active]);

  const pointSource = (target: EventTarget | null, clientX: number, clientY: number) => {
    if (!preview.onPoint || !(target instanceof Element)) return false;
    const page = target.closest<HTMLElement>("[data-pdf-page]");
    if (!page) return false;
    const bounds = page.getBoundingClientRect();
    preview.onPoint({ page: Number(page.dataset.pdfPage), x: (clientX - bounds.left) / zoom, y: (clientY - bounds.top) / zoom });
    return true;
  };
  return <div onDoubleClick={event => { pointSource(event.target, event.clientX, event.clientY); }} onTouchStart={event => {
    if (!preview.onPoint) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || pinching) { sourceTap.current = null; return; }
    const previous = sourceTap.current, now = performance.now();
    const second = !!previous && now - previous.up < 350 && Math.hypot(touch.clientX - previous.x, touch.clientY - previous.y) < 24;
    sourceTap.current = { x: touch.clientX, y: touch.clientY, start: now, up: second ? previous.up : -Infinity, moved: false };
  }} onTouchMove={event => {
    const tap = sourceTap.current, touch = event.touches[0];
    if (tap && touch && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > 10) tap.moved = true;
  }} onTouchCancel={() => { sourceTap.current = null; }} onTouchEnd={event => {
    // A double tap shows the tapped text in the source, like double-click.
    const tap = sourceTap.current, touch = event.changedTouches[0];
    if (!tap || !touch || event.touches.length) return;
    const now = performance.now();
    if (tap.moved || pinching || now - tap.start > 300) { sourceTap.current = null; return; }
    if (now - tap.up < 350 && pointSource(event.target, touch.clientX, touch.clientY)) {
      // The source pane replaces the PDF: its emulated mouse click must not
      // land there and move the caret, and WebKit must not zoom or select.
      event.preventDefault(); sourceTap.current = null; return;
    }
    tap.up = now;
  }} ref={root} data-pdf-ios={IS_IOS || undefined} data-pdf-ipad={IS_IPAD || undefined} tabIndex={-1} onKeyDown={event => {
    const key = event.nativeEvent;
    const step = matchesShortcut(key, "ArrowRight") ? 1 : matchesShortcut(key, "ArrowLeft") ? -1 : 0;
    if (!step || !pages.length || !acceptsPdfShortcut(key, [root.current, document.getElementById("pdf-toolbar")])) return;
    event.preventDefault();
    const page = shownPage.current + step;
    if (page >= 1 && page <= pages.length) jump(page);
  }} className="pdf-viewer @container/pdf relative flex h-full min-h-0 min-w-0 flex-col bg-background">
    {find.bar}
    {error ? <p role="alert" className="m-auto min-h-0 max-w-full overflow-y-auto p-4 text-sm text-destructive [overflow-wrap:anywhere]">{error}</p> : <div ref={container} tabIndex={0} className="pdf-viewport min-h-0 flex-1 overflow-auto overscroll-contain" style={{ overflowAnchor: "none" }} onScroll={scheduleMeasure}>
      {!pages.length && <p className="p-8 text-center text-sm text-muted-foreground">Loading PDF</p>}
      <div className="relative">
        <div ref={content} className="grid min-w-full w-max justify-items-center gap-4 pb-4">{sizes.map((size, index) => <PdfPage retryPage={failed.has(index) ? retry : undefined} onRendered={previewRendered} highlight={preview.highlight?.page === index + 1 ? preview.highlight : undefined} find={find} key={index} page={pages[index]} pageNumber={index + 1} width={size.width} height={size.height} zoom={zoom} active={activeSet.has(index)} />)}</div>
      </div>
    </div>}
  </div>;
}
