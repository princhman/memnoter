import { DocumentZoom } from "./document-zoom";
// Review build only: the LaTeX preview keeps its branch copy of the PDF viewer.
// @ts-nocheck -- typed against the LaTeX branch; unassigned PDFs and native drawing never reach the preview.
import { PdfPageFailure, usePdfPageRequests } from "./pdf-page-requests";
import { acquirePreviewWorker } from "@/lib/latex/preview-worker";
import { previewPageFingerprint } from "@/lib/latex/page-fingerprint";
import { previewTextChunkSize, schedulePreviewWork, schedulePreviewRender } from "@/lib/latex/preview-work";
import { toast } from "sonner";
import { useBankGate, type CropDraft } from "@/lib/question-bank";
import { QuestionCropDialog } from "./question-crop-dialog";
import { QuestionDetectDialog } from "./question-detect-dialog";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { usePdfFind, PdfFindHighlights } from "./pdf-find";
import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { pdfSelectionControls } from "@/lib/pdf-selection-controls";
import { usePdfAnnotations } from "@/lib/pdf-annotation-store";
import { parsePdfAnnotationColor, type PdfAnnotationColor, type PdfAnnotation, type PdfAnnotationAnchor } from "@/lib/pdf-annotations";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import { PdfAnnotationLayer } from "./pdf-annotation-layer";
import { PdfHighlightColors, pdfHighlightColors } from "./pdf-highlight-colors";
import { PdfAnnotationPopover, pdfAnnotationPosition } from "./pdf-annotation-popover";
import { usePdfQuoteNavigation } from "@/lib/pdf-quote-navigation";
import { usePdfQuoteRegions, type PdfQuoteRegion } from "@/lib/use-pdf-quote-regions";
import { PdfQuoteRegions } from "./pdf-quote-regions";
import { acceptsPdfShortcut, action, formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import { loadPdf, loadPdfBytes, type PdfByteSource } from "@/lib/pdf-loading";
import "pdfjs-dist/web/pdf_viewer.css";
import { ArrowUpRight, PanelRight, SquareDashedMousePointer, Highlighter, MessageSquare, Quote, ChevronDown, X } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { setDocumentPageCount, type DocumentRecord } from "@/lib/documents";
import { isNativeHost, postNativeEvent } from "@/lib/backend";
import { parsePage, readPdfView, writePdfView, visiblePages } from "@/lib/pdf-state";
import { documentsKey } from "@/lib/use-documents";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import { openPdfPane, pdfPageRequest } from "@/lib/pdf-pane";
import { registerCommand } from "@/lib/commands";
import { ToolButton } from "./ui/tool-button";
import { PdfRegionSelection } from "./pdf-region-selection";
import { cropPdfCanvas, type PdfRegion } from "@/lib/pdf-quote";
import { readPdfTextSelection } from "@/lib/pdf-text-selection";
import { pdfQuoteStore } from "@/lib/pending-pdf-quote";
import { useSelector } from "@tanstack/react-store";
import { cn } from "@/lib/utils";
import { menuRowClass, surfaceClass } from "./ui/surface";
import { Button } from "./ui/button";

const PAGE_GAP = 16;
type ZoomAnchor = { page: number; x: number; y: number; clientX: number; clientY: number };
const clampZoom = (value: number) => Math.max(0.25, Math.min(3, Math.round(value * 1e6) / 1e6));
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
const PdfPage = memo(function PdfPage({ retryPage, page, pageNumber, width, height, zoom, active, selecting, annotations, onAnnotationOpen, quoteRegions, quoteNavigationDisabled, onQuoteNavigate, onSelect, onCancel, find, highlight, background = false, onRendered }: { retryPage?: (index: number) => void; onRendered?: () => void; background?: boolean; highlight?: { x: number; y: number; width: number; height: number }; find: ReturnType<typeof usePdfFind>; page?: PDFPageProxy; pageNumber: number; width: number; height: number; zoom: number; active: boolean; selecting: boolean; annotations: readonly PdfAnnotation[]; onAnnotationOpen: (id: string, bounds: DOMRect, page: number) => void; quoteRegions?: readonly PdfQuoteRegion[]; quoteNavigationDisabled: boolean; onQuoteNavigate: (quoteId: string) => void; onSelect: (canvas: HTMLCanvasElement, region: PdfRegion, pageNumber: number, rotation: number) => void; onCancel: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const staging = useRef<HTMLCanvasElement | null>(null);
  const painted = useRef<{ fingerprint: string; zoom: number } | null>(null);
  const text = useRef<HTMLDivElement>(null);
  const textVersion = useRef<{ fingerprint: string; zoom: number } | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState<{ page: PDFPageProxy; zoom: number } | null>(null);
  const live = active && (background || !!page);
  const findMatches = useMemo(() => find.matches.filter(match => match.page === pageNumber), [find.matches, pageNumber]);
  useLayoutEffect(() => {
    if (background && live && surface.current && !canvas.current) {
      canvas.current = document.createElement("canvas");
      canvas.current.className = "absolute inset-0 size-full";
      surface.current.replaceChildren(canvas.current);
    }
    const target = canvas.current;
    const layer = text.current;
    if (!live || !page || !target || !layer) return;
    let disposed = false;
    setReady(null); setError("");
    let render: ReturnType<PDFPageProxy["render"]> | undefined;
    let textLayer: TextLayer | undefined;
    let bitmap: HTMLCanvasElement | undefined;
    const draw = async () => {
      const fingerprint = background ? await previewPageFingerprint(page) : null;
      if (disposed) return;
      const reuse = !!fingerprint && painted.current?.fingerprint === fingerprint && painted.current.zoom === zoom && target.width > 0;
      if (reuse) {
        onRendered?.();
        if (textVersion.current?.fingerprint === fingerprint && textVersion.current.zoom === zoom) {
          setReady({ page, zoom });
          return;
        }
      }
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: zoom });
      // Keep displayed pixels until the replacement is complete, including zoom.
      if (!reuse) {
        bitmap = background ? staging.current ??= document.createElement("canvas") : document.createElement("canvas");
        const bitmapWidth = Math.ceil(viewport.width * ratio), bitmapHeight = Math.ceil(viewport.height * ratio);
        if (bitmap.width !== bitmapWidth) bitmap.width = bitmapWidth;
        if (bitmap.height !== bitmapHeight) bitmap.height = bitmapHeight;
        if (background) bitmap.getContext("2d", { alpha: false, willReadFrequently: true })?.clearRect(0, 0, bitmap.width, bitmap.height);
        render = page.render({ canvas: bitmap, viewport, transform: [ratio, 0, 0, ratio, 0, 0], ...(background ? { useRequestAnimationFrame: false } : {}) });
        if (background) render.onContinue = schedulePreviewRender;
      }
      const nextText = background ? layer : document.createElement("div");
      const renderText = () => {
        if (background) layer.replaceChildren();
        const source = page.streamTextContent();
        const textSource = background ? source.pipeThrough(new TransformStream({
          async transform(chunk: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>, controller) {
            for (let index = 0; index < chunk.items.length;) {
              const length = previewTextChunkSize();
              await new Promise<void>(resolve => schedulePreviewWork(resolve));
              if (disposed) return;
              controller.enqueue({ ...chunk, items: chunk.items.slice(index, index + length) });
              index += length;
            }
          },
        })) : source;
        textLayer = new TextLayer({ textContentSource: textSource, container: nextText, viewport });
        return textLayer.render().then(() => {
          if (disposed) return;
          if (!background) {
            layer.style.cssText = nextText.style.cssText;
            layer.replaceChildren(...nextText.childNodes);
          }
          textVersion.current = fingerprint ? { fingerprint, zoom } : null;
          setReady({ page, zoom });
        });
      };
      // PDF.js already yields canvas work between frames. Text selection must
      // neither delay its continuations nor hold back completed pixels.
      const textPromise = background ? undefined : renderText();
      if (background) await render?.promise;
      else await Promise.all([render?.promise, textPromise]);
      if (disposed) return;
      if (!reuse && bitmap) {
        if (background) {
          // Present the completed backing store atomically. Copying a Retina
          // bitmap through drawImage can stall WebKit's main thread for 80 ms.
          bitmap.className = target.className;
          surface.current?.replaceChildren(bitmap);
          canvas.current = bitmap;
          staging.current = target;
        } else {
          target.width = bitmap.width; target.height = bitmap.height;
          const context = target.getContext("2d");
          if (!context) throw new Error("PDF canvas is unavailable");
          context.drawImage(bitmap, 0, 0);
        }
        painted.current = fingerprint ? { fingerprint, zoom } : null;
        onRendered?.();
      }
      if (background) {
        await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
        if (!disposed) await renderText();
      }
    };
    void draw().catch(error => { if (!disposed) setError(String(error)); }).finally(() => {
      // WebKit can defer drawImage until compositing. Keep the preview staging
      // surface intact and reuse it instead of allocating another backing store.
      if (!background && bitmap) { bitmap.width = 0; bitmap.height = 0; }
    });
    return () => { disposed = true; render?.cancel(); textLayer?.cancel(); };
  }, [page, zoom, live, background, onRendered]);
  useLayoutEffect(() => {
    if (live) return;
    painted.current = null; textVersion.current = null;
    if (background && canvas.current) { canvas.current.width = 0; canvas.current.height = 0; canvas.current = null; }
    const bitmap = staging.current;
    if (bitmap) { bitmap.width = 0; bitmap.height = 0; staging.current = null; }
  }, [live, background]);
  useLayoutEffect(() => () => {
    if (background && canvas.current) { canvas.current.width = 0; canvas.current.height = 0; canvas.current = null; }
    const bitmap = staging.current;
    if (bitmap) { bitmap.width = 0; bitmap.height = 0; staging.current = null; }
  }, [background]);
  return <div data-pdf-page={pageNumber} className="pdf-page relative shrink-0 bg-white shadow-sm" style={{ width, height, "--scale-factor": zoom, "--total-scale-factor": zoom * (page?.userUnit ?? 1) } as React.CSSProperties}>
    {live && <>{background ? <div ref={surface} className="pdf-canvas-surface absolute inset-0 size-full" /> : <canvas ref={canvas} className="absolute inset-0 size-full" />}<div ref={text} className="textLayer" /></>}
    {live && <PdfFindHighlights layer={text} matches={findMatches} selected={find.selected} ready={ready} />}
    {live && <PdfAnnotationLayer annotations={annotations} pageNumber={pageNumber} disabled={quoteNavigationDisabled} onOpen={onAnnotationOpen} />}
    {live && <PdfQuoteRegions regions={quoteRegions} disabled={quoteNavigationDisabled} onNavigate={onQuoteNavigate} />}
    {live && ready && ready.page === page && ready.zoom === zoom && selecting && <PdfRegionSelection key={zoom} onCancel={onCancel} onSelect={region => { if (canvas.current) onSelect(canvas.current, region, pageNumber, page?.rotate ?? 0); }} />}
    {highlight && <div className="pointer-events-none absolute z-20 bg-primary/20 ring-2 ring-primary" style={{ left: `${highlight.x * 100}%`, top: `${highlight.y * 100}%`, width: `${highlight.width * 100}%`, height: `${highlight.height * 100}%` }} />}
    {retryPage && <PdfPageFailure page={pageNumber} retry={retryPage} />}
    {error && <p role="alert" className="relative bg-background p-2 text-sm text-destructive">{error}</p>}
  </div>;
});

// Full screen puts the tools in the app header; the pane gets one slim row,
// with the pane's own controls on either side of them.
function ReaderTools({ children, fullscreen, leading, trailing }: { children: ReactNode; fullscreen: boolean; leading?: ReactNode; trailing?: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (fullscreen) setTarget(document.getElementById("pdf-toolbar")); }, [fullscreen]);
  if (fullscreen) return target && createPortal(children, target);
  return <div className="pdf-reader-tools flex h-9 shrink-0 items-center gap-1 border-b bg-background px-1.5">
    <div className="pdf-reader-leading flex min-w-0 flex-1 items-center gap-1">{leading}</div><div className="pdf-reader-controls contents">{children}</div>{trailing && <div className="pdf-reader-trailing contents">{trailing}</div>}
  </div>;
}

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** The LaTeX toolbar owns preview zoom. Leave the native PDF reader controls alone. */
export function PdfViewer({ doc, fullscreen = false, leading, trailing, initialPage, nativeTools = false, worksheetReference = false, preview }: { preview?: { source: PdfByteSource; provisional?: boolean; onPresented?: (source: PdfByteSource) => void; zoom?: number; onZoom?: (value: number) => void; onPageWidth?: (width: number) => void; onPoint?: (point: { page: number; x: number; y: number }) => void; highlight?: { page: number; x: number; y: number; width: number; height: number } }; doc: DocumentRecord; fullscreen?: boolean; leading?: ReactNode; trailing?: ReactNode; initialPage?: number; nativeTools?: boolean; worksheetReference?: boolean }) {
  const bankEnabled = useBankGate() && !!doc.moduleId && !worksheetReference && !preview;
  const [questionCropping, setQuestionCropping] = useState(false);
  const [questionDraft, setQuestionDraft] = useState<CropDraft | null>(null);
  useEffect(() => () => { if (questionDraft) URL.revokeObjectURL(questionDraft.url); }, [questionDraft]);
  const [detectingQuestions, setDetectingQuestions] = useState(false);
  useEffect(() => { setQuestionDraft(null); setQuestionCropping(false); setDetectingQuestions(false); }, [doc.id]);
  const nativeSelectionMenu = nativeTools && isNativeHost();
  const savedTextSelection = useRef<ReturnType<typeof readPdfTextSelection>>(null);
  const client = useQueryClient();
  const quoteRegions = usePdfQuoteRegions(doc.moduleId, doc.id);
  const navigateToQuote = usePdfQuoteNavigation(doc.moduleId);
  const root = useRef<HTMLDivElement>(null);
  const sourceTap = useRef<{ x: number; y: number; start: number; up: number; moved: boolean } | null>(null);
  const pageInput = useRef<HTMLInputElement>(null);
  const [selecting, setSelecting] = useState(false);
  const annotations = usePdfAnnotations(doc.id, !preview);
  const [writeBlocked, setWriteBlocked] = useState(false);
  useEffect(() => watchWriteAdmission(setWriteBlocked), []);
  const [highlightColor, setHighlightColor] = useState<PdfAnnotationColor>(() => {
    try { return parsePdfAnnotationColor(localStorage.getItem("pdf-highlight-color")) ?? "primary"; } catch { return "primary"; }
  });
  const [showHighlightColors, setShowHighlightColors] = useState(false);
  const chooseHighlightColor = (color: PdfAnnotationColor) => {
    setHighlightColor(color);
    try { localStorage.setItem("pdf-highlight-color", color); } catch { /* Preference storage may be unavailable. */ }
  };
  const [annotationArea, setAnnotationArea] = useState(false);
  type AnnotationEditor = { left: number; top: number; anchorPage: number } & (
    | { kind: "existing"; id: string }
    | { kind: "new"; anchors: readonly PdfAnnotationAnchor[]; excerpt?: string }
    | { kind: "area"; anchors: readonly PdfAnnotationAnchor[] }
  );
  const [annotationEditor, setAnnotationEditor] = useState<AnnotationEditor | null>(null);
  const annotationMenu = useRef<HTMLDivElement>(null);
  const annotationPosition = useCallback((bounds: DOMRect) =>
    pdfAnnotationPosition(root.current, container.current, annotationMenu.current, bounds), []);
  const openAnnotation = useCallback((id: string, bounds: DOMRect, page: number) => {
    setAnnotationEditor({ kind: "existing", id, anchorPage: page, ...annotationPosition(bounds) });
  }, [annotationPosition]);
  useEffect(() => { setAnnotationEditor(null); setAnnotationArea(false); }, [doc.id]);
  const [cropping, setCropping] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const pendingPdfQuote = pdfQuoteStore(doc.moduleId);
  const pending = useSelector(pendingPdfQuote, state => state);
  const cropBusy = useRef(false);
  const documentIdentity = useRef(doc.id);
  documentIdentity.current = doc.id;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const cancelSelection = useCallback(() => { setSelecting(false); setAnnotationArea(false); setQuestionCropping(false); }, []);
  useEffect(() => {
    if (!selecting) return;
    const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") cancelSelection(); };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [selecting, cancelSelection]);
  const selectRegion = useCallback(async (canvas: HTMLCanvasElement, region: PdfRegion, page: number, rotation: number) => {
    if (annotationArea) {
      const bounds = canvas.getBoundingClientRect();
      setAnnotationEditor({ kind: "area", anchorPage: page, anchors: [{ page, regions: [region] }], ...annotationPosition(new DOMRect(bounds.left + region.x * bounds.width, bounds.top + region.y * bounds.height, region.width * bounds.width, region.height * bounds.height)) });
      setSelecting(false); setAnnotationArea(false); setShowHighlightColors(false); return;
    }
    if (cropBusy.current || pendingPdfQuote.state) return;
    cropBusy.current = true; setCropping(true); setQuoteError(""); setSelecting(false);
    try {
      const blob = await cropPdfCanvas(canvas, region);
      if (questionCropping && bankEnabled) {
        const header = new DataView(await blob.arrayBuffer());
        if (!mounted.current || documentIdentity.current !== doc.id) return;
        setQuestionDraft({ blob, url: URL.createObjectURL(blob), sourcePdfFileId: doc.id, pageIndex: page - 1,
          rect: [region.x, region.y, region.width, region.height], rotation: ((rotation % 360 + 360) % 360) as CropDraft["rotation"], pixelSize: [header.getUint32(16), header.getUint32(20)] });
        setQuestionCropping(false); return;
      }
      if (!mounted.current || documentIdentity.current !== doc.id) return;
      const moduleId = doc.moduleId;
      if (!moduleId) return;
      if (pendingPdfQuote.state) throw new Error("Another quote is waiting. Finish it, then select this region again.");
      pendingPdfQuote.setState(previous => previous ?? ({ id: crypto.randomUUID(), kind: "image", moduleId, file: new File([blob], `${doc.name}, page ${page}.png`, { type: "image/png" }),
        source: { documentId: doc.id, name: doc.name, page, region }, status: "draft" }));
    } catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); setSelecting(!pendingPdfQuote.state); }
    finally { cropBusy.current = false; setCropping(false); }
  }, [doc.id, doc.moduleId, doc.name, annotationArea, annotationPosition, questionCropping, bankEnabled]);
  const navigate = useNavigate();
  const [saved] = useState(() => readPdfView(doc.id));
  const previewZoom = preview?.onZoom;
  const [zoom, setZoom] = useState(preview?.zoom ?? saved.zoom);
  useEffect(() => { if (preview?.zoom !== undefined) setZoom(preview.zoom); }, [preview?.zoom]);
  const [pinching, setPinching] = useState(false);
  const zoomValue = useRef(zoom);
  zoomValue.current = zoom;
  const content = useRef<HTMLDivElement>(null);
  const previewPages = useRef<HTMLElement[]>([]);
  const pinchActive = useRef(false);
  const zoomAnchor = useRef<ZoomAnchor | null>(null);
  const finishPinch = useRef<(() => number) | null>(null);
  const [current, setCurrent] = useState(saved.page);
  const [input, setInput] = useState(String(saved.page));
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
  const previewEnabled = !!preview;
  const [presentedPreview, setPresentedPreview] = useState<PreviewLoading | null>(null);
  const { pages, resetPages, failed, retry } = usePdfPageRequests(pdf, active, previewEnabled && presentedPreview !== pdf?.loadingTask);
  const previewRendered = usePreviewRendered(pdf, previewLoading, displayedPreview, setPresentedPreview);
  const previewSources = useRef(new WeakMap<PreviewLoading, PdfByteSource>());
  const onPreviewPresented = preview?.onPresented;
  useEffect(() => {
    const source = presentedPreview && previewSources.current.get(presentedPreview);
    if (source) onPreviewPresented?.(source);
  }, [presentedPreview, onPreviewPresented]);
  useEffect(() => {
    // A final pass can reuse an already accepted byte source. Changing its
    // authority alone must not reload a painted document.
    if (preview && !preview.provisional && loadedPdf.current && previewSources.current.get(loadedPdf.current.loadingTask) === preview.source) return;
    if (!preview) { restored.current = false; pageJump.current = null; loadedPdf.current = null; setPdf(null); resetPages(); }
    setError(""); setSelecting(false);
    if (!preview && !doc.available) { requestSyncedFile(doc.id); return; }
    let disposed = false;
    const abort = new AbortController();
    let loading: Awaited<ReturnType<typeof loadPdf>> | undefined;
    void (async () => {
      if (preview && !byteWorker.current) byteWorker.current = acquirePreviewWorker();
      loading = preview ? loadPdfBytes(preview.source.read(), byteWorker.current?.worker) : await loadPdf(doc.id, abort.signal);
      if (preview) previewSources.current.set(loading, preview.source);
      if (disposed) { void loading.destroy(); return; }
      const loaded = await loading.promise;
      if (disposed) { void loading.destroy(); return; }
      // A provisional PDF without the current reading page cannot replace the
      // displayed document. Keep that page until authoritative settlement.
      if (preview?.provisional && restored.current && loadedPdf.current && loaded.numPages < shownPage.current) { void loading.destroy(); return; }
      // A refresh must not reload the entire history of pages visited. Start
      // with the reading position; all other page proxies remain lazy.
      const firstIndex = preview ? Math.min(shownPage.current - 1, loaded.numPages - 1) : 0;
      const first = await loaded.getPage(firstIndex + 1);
      const previousLoading = previewLoading.current;
      if (disposed) { void loading.destroy(); return; }
      if (preview) previewLoading.current = loading;
      const viewport = first.getViewport({ scale: 1 });
      preview?.onPageWidth?.(viewport.width);
      if (!preview || !restored.current) setBase({ width: viewport.width, height: viewport.height });
      resetPages(first, loaded.numPages, firstIndex);
      loadedPdf.current = loaded;
      setPdf(loaded);
      // A displayed document survives until the replacement bitmap is ready.
      // Superseded loads that never reached the screen can retire immediately.
      if (preview && previousLoading && previousLoading !== displayedPreview.current) void previousLoading.destroy();
      if (!preview && doc.pageCount === null) {
        // Page count is optional metadata. Keep the loaded document readable.
        void setDocumentPageCount({ id: doc.id, pageCount: loaded.numPages })
          .then(() => client.invalidateQueries({ queryKey: documentsKey }))
          .catch(() => { if (!disposed) toast.error("Could not save the PDF page count."); });
      }
    })().catch(error => { if (!disposed) setError(error instanceof Error ? error.message : String(error)); });
    return () => { disposed = true; abort.abort(); if (!preview || previewLoading.current !== loading) void loading?.destroy(); };
    // Not keyed on pageCount: saving it must not reload the document.
  }, [doc.id, doc.available, client, preview?.source, preview?.provisional]);

  const knownSizes = useRef<Size[]>([]);
  const previewModeForSizes = !!preview;
  const sizes = useMemo(() => pages.map((page, index) => {
    if (page) {
      const viewport = page.getViewport({ scale: 1 });
      knownSizes.current[index] = { width: viewport.width, height: viewport.height };
    }
    const size = page || previewModeForSizes ? knownSizes.current[index] ?? base : base;
    return { width: size.width * zoom, height: size.height * zoom };
  }), [pages, zoom, base, previewModeForSizes]);
  const heights = useMemo(() => sizes.map(size => size.height + PAGE_GAP), [sizes]);
  const latestHeights = useRef(heights);
  latestHeights.current = heights;

  const priorHeights = useRef(heights);
  useLayoutEffect(() => {
    const old = priorHeights.current;
    priorHeights.current = heights;
    const element = container.current;
    if (!preview || !element || !old.length || zoomAnchor.current) return;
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
    const next = visiblePages(rows, element.scrollTop, element.clientHeight, preview ? 0 : 1);
    setActive(previous => sameList(previous, next) ? previous : next);
    let offset = 0; let page = 1;
    for (let i = 0; i < rows.length; i++) { if (offset > element.scrollTop + 1) break; page = i + 1; offset += rows[i]; }
    const requested = pageJump.current;
    if (requested && Math.abs(requested.scrollTop - element.scrollTop) < 1) page = requested.page;
    else pageJump.current = null;
    if (shownPage.current !== page) {
      shownPage.current = page;
      setCurrent(page);
      setInput(String(page));
    }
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
  const find = usePdfFind(pdf, root, fullscreen, jump);
  useLayoutEffect(() => {
    if (pages.length && !restored.current) {
      restored.current = true;
      if (initialPage !== undefined && initialPage > pages.length) {
        toast(`Page ${initialPage} is unavailable in this PDF.`, { duration: 6000 });
        jump(1);
      } else {
        jump(initialPage ?? Math.min(saved.page, pages.length));
      }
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
    const destination = preview?.highlight, element = container.current;
    const size = destination && sizes[destination.page - 1];
    if (!destination || !element || !size || !pdf) return;
    // The viewport owns navigation and activates lazy pages at the destination.
    const top = heights.slice(0, destination.page - 1).reduce((sum, height) => sum + height, 0);
    element.scrollTop = top + (destination.y + destination.height / 2) * size.height - element.clientHeight / 2;
    const left = destination.x * size.width, width = destination.width * size.width;
    element.scrollLeft = width > element.clientWidth ? left - 16 : left + width / 2 - element.clientWidth / 2;
    pageJump.current = { page: destination.page, scrollTop: element.scrollTop };
    measure();
  }, [preview?.highlight, pdf, sizes]);
  useEffect(() => {
    if (preview || !pdf || !restored.current || current !== shownPage.current) return;
    writePdfView(doc.id, { page: current, zoom });
  }, [doc.id, current, zoom, pdf]);
  function anchorAt(clientX?: number, clientY?: number): ZoomAnchor | null {
    const element = container.current;
    if (!element || !content.current) return null;
    const viewport = element.getBoundingClientRect();
    const x = clientX ?? viewport.left + element.clientWidth / 2;
    const y = clientY ?? viewport.top + element.clientHeight / 2;
    const pageElements = Array.from(content.current.children);
    const page = pageElements.findIndex(element => element.getBoundingClientRect().bottom >= y);
    const index = page < 0 ? pageElements.length - 1 : page;
    const bounds = pageElements[index]?.getBoundingClientRect();
    return bounds ? { page: index, x: (x - bounds.left) / bounds.width, y: (y - bounds.top) / bounds.height, clientX: x, clientY: y } : null;
  }
  function clearPreview() {
    for (const page of previewPages.current) { page.style.transform = ""; page.style.transformOrigin = ""; page.style.willChange = ""; }
    previewPages.current = [];
    if (content.current) {
      content.current.style.pointerEvents = "";
      content.current.style.overflow = "";
    }
  }
  function restoreZoomAnchor(anchor: ZoomAnchor | null) {
    const element = container.current;
    const page = anchor && content.current?.children[anchor.page];
    if (element && anchor && page) {
      const bounds = page.getBoundingClientRect();
      element.scrollLeft += bounds.left + bounds.width * anchor.x - anchor.clientX;
      element.scrollTop += bounds.top + bounds.height * anchor.y - anchor.clientY;
      measure();
    }
  }
  useLayoutEffect(() => {
    clearPreview();
    restoreZoomAnchor(zoomAnchor.current);
    zoomAnchor.current = null;
  }, [zoom]);
  function changeZoom(next: number) {
    const value = clampZoom(next);
    if (value === zoomValue.current) return;
    clearPreview();
    zoomAnchor.current = anchorAt();
    setZoom(value);
    previewZoom?.(value);
  }
  // Wheel pinch is Chromium's desktop trackpad protocol; WebKit also emits
  // gesture events. Only this viewport cancels browser zoom, never ordinary scroll.
  const captureAnchor = useRef(anchorAt);
  captureAnchor.current = anchorAt;
  useEffect(() => {
    const element = container.current;
    const grid = content.current;
    if (!element || !grid) return;
    const viewportHeight = () => element.clientHeight;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previewFrame = 0;
    let preview = zoomValue.current;
    let anchor: ZoomAnchor | null = null;
    let native = false;
    let nativeBase = preview;
    let ignoreWheelUntil = 0;
    let ignoreNativeUntil = 0;
    let suppressNativeGesture = false;
    let panX = 0, panY = 0;
    let touch: { ids: [number, number]; distance: number; base: number; x: number; y: number } | null = null;
    let touchBlocked = false;
    let releaseTouchTargets: (() => void)[] = [];
    const clearTouchTargets = () => { releaseTouchTargets.forEach(release => release()); releaseTouchTargets = []; };
    function finish() {
      if (native) { native = false; ignoreWheelUntil = performance.now() + 250; }
      if (!anchor) return zoomValue.current;
      clearTimeout(timer);
      cancelAnimationFrame(previewFrame); previewFrame = 0;
      pinchActive.current = false;
      if (touch) {
        touch = null; touchBlocked = true;
        ignoreNativeUntil = ignoreWheelUntil = performance.now() + 250;
      }
      if (preview !== zoomValue.current) {
        zoomAnchor.current = anchor;
        setZoom(preview);
        previewZoom?.(preview);
      } else { clearPreview(); restoreZoomAnchor(anchor); }
      anchor = null;
      setPinching(false);
      return preview;
    }
    finishPinch.current = finish;
    const show = (value: number, point: { clientX?: number; clientY?: number }) => {
      if (!anchor) {
        panX = 0; panY = 0;
        anchor = captureAnchor.current(point.clientX, point.clientY);
        if (!anchor) return;
        const selection = window.getSelection();
        if (selection?.anchorNode && grid.contains(selection.anchorNode)) selection.removeAllRanges();
        pinchActive.current = true;
        setPinching(true);
        // Promote only the rendered pages, rather than the entire long document.
        // Cache geometry once; incoming events only update the latest scale.
        previewPages.current = Array.from(grid.querySelectorAll("canvas")).flatMap(canvas => { const page = canvas.closest<HTMLElement>(".pdf-page"); return page ? [page] : []; });
        const origin = anchor;
        const origins = previewPages.current.map(page => {
          const bounds = page.getBoundingClientRect();
          return `${origin.clientX - bounds.left}px ${origin.clientY - bounds.top}px`;
        });
        previewPages.current.forEach((page, index) => { page.style.transformOrigin = origins[index]; page.style.willChange = "transform"; });
        grid.style.pointerEvents = "none";
        // Transforms can otherwise grow the scrollable overflow and introduce
        // a scrollbar (and a narrower viewport) before the zoom commits.
        if (!touch) grid.style.overflow = "clip";
      }
      preview = clampZoom(value);
      if (!previewFrame) previewFrame = requestAnimationFrame(() => {
        previewFrame = 0;
        for (const page of previewPages.current) page.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${preview / zoomValue.current})`;
      });
      clearTimeout(timer);
      // A pause is not the end of a native gesture. Keep its preview until
      // gestureend; a longer watchdog recovers a lost end event.
      timer = touch ? undefined : setTimeout(finish, native ? 2000 : 240);
    };
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (touch || touchBlocked || native || performance.now() < ignoreWheelUntil) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight() : 1);
      show((anchor ? preview : zoomValue.current) * Math.exp(-delta * 0.01), event);
    }
    function gesture(event: Event) {
      event.preventDefault();
      if (event.type === "gesturestart") suppressNativeGesture = !!touch || touchBlocked || performance.now() < ignoreNativeUntil;
      if (suppressNativeGesture) { if (event.type === "gestureend") suppressNativeGesture = false; return; }
      if (touch || touchBlocked || performance.now() < ignoreNativeUntil) return;
      if (event.type === "gesturestart") {
        native = true;
        // Continue a leading wheel preview if WebKit sends both protocols.
        nativeBase = anchor ? preview : zoomValue.current;
      }
      if (!native) return;
      const ending = event.type === "gestureend";
      const { scale = ending ? undefined : 1, clientX, clientY } = event as Event & Partial<Pick<MouseEvent, "clientX" | "clientY">> & { scale?: number };
      const validScale = typeof scale === "number" && Number.isFinite(scale) && scale > 0;
      if (!validScale && !ending) return;
      const hasPoint = typeof clientX === "number" && Number.isFinite(clientX) && typeof clientY === "number" && Number.isFinite(clientY);
      if (anchor && hasPoint) {
        panX += clientX - anchor.clientX;
        panY += clientY - anchor.clientY;
        anchor = { ...anchor, clientX, clientY };
      }
      if (validScale) show(nativeBase * scale, hasPoint ? { clientX, clientY } : {});
      if (ending) finish();
    }
    const ownTouch = (contact: Touch) => contact.target instanceof Node && element.contains(contact.target);
    const beginTouch = (event: TouchEvent) => {
      if (touchBlocked || event.touches.length < 2) return;
      if (event.touches.length !== 2) {
        if (touch) { event.preventDefault(); finish(); touch = null; touchBlocked = true; }
        return;
      }
      const first = event.touches[0], second = event.touches[1];
      if (touch || !ownTouch(first) || !ownTouch(second)) return;
      const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
      if (!distance) return;
      event.preventDefault();
      clearTimeout(timer); cancelAnimationFrame(previewFrame); previewFrame = 0; clearPreview(); anchor = null; native = false; suppressNativeGesture = true;
      touch = { ids: [first.identifier, second.identifier], distance, base: zoomValue.current,
        x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 };
      show(touch.base, { clientX: touch.x, clientY: touch.y });
      clearTouchTargets();
      // TouchEvents retain their original target. Cancelling a crop removes
      // that overlay, so also track its remaining events on the detached node.
      for (const target of new Set([first.target, second.target])) {
        const forward = (event: Event) => {
          if (!(target instanceof Node) || target.isConnected || !(event instanceof TouchEvent)) return;
          if (event.type === "touchmove") moveTouch(event); else endTouch(event);
        };
        for (const type of ["touchmove", "touchend", "touchcancel"]) target.addEventListener(type, forward, { passive: false });
        releaseTouchTargets.push(() => { for (const type of ["touchmove", "touchend", "touchcancel"]) target.removeEventListener(type, forward); });
      }
    };
    const moveTouch = (event: TouchEvent) => {
      if (touchBlocked) { event.preventDefault(); return; }
      if (!touch) return;
      event.preventDefault();
      const contacts = Array.from(event.touches);
      const first = contacts.find(contact => contact.identifier === touch?.ids[0]);
      const second = contacts.find(contact => contact.identifier === touch?.ids[1]);
      if (!first || !second || contacts.length !== 2) return;
      const x = (first.clientX + second.clientX) / 2, y = (first.clientY + second.clientY) / 2;
      const value = touch.base * Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) / touch.distance;
      show(value, { clientX: x, clientY: y });
      panX = x - touch.x; panY = y - touch.y;
      if (anchor) anchor = { ...anchor, clientX: x, clientY: y };
    };
    const endTouch = (event: TouchEvent) => {
      if (!touch && !touchBlocked) return;
      event.preventDefault();
      if (event.touches.length >= 2 && event.type !== "touchcancel") return;
      if (event.type === "touchcancel") {
        clearTimeout(timer); cancelAnimationFrame(previewFrame); previewFrame = 0;
        clearPreview(); anchor = null; pinchActive.current = false; setPinching(false);
      } else finish();
      touch = null; touchBlocked = event.touches.length > 0;
      if (!touchBlocked) clearTouchTargets();
      ignoreNativeUntil = ignoreWheelUntil = performance.now() + 250;
    };
    element.addEventListener("touchstart", beginTouch, { capture: true, passive: false });
    element.addEventListener("touchmove", moveTouch, { capture: true, passive: false });
    element.addEventListener("touchend", endTouch, { capture: true, passive: false });
    element.addEventListener("touchcancel", endTouch, { capture: true, passive: false });
    element.addEventListener("wheel", wheel, { passive: false });
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.addEventListener(type, gesture, { passive: false });
    return () => {
      clearTimeout(timer); cancelAnimationFrame(previewFrame); clearTouchTargets(); pinchActive.current = false; finishPinch.current = null; clearPreview();
      element.removeEventListener("touchstart", beginTouch, true);
      element.removeEventListener("touchmove", moveTouch, true);
      element.removeEventListener("touchend", endTouch, true);
      element.removeEventListener("touchcancel", endTouch, true);
      element.removeEventListener("wheel", wheel);
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.removeEventListener(type, gesture);
    };
  }, [doc.available, error, previewZoom]);
  const textMenu = useRef<HTMLDivElement>(null);
  const scrollingContent = useRef<HTMLDivElement>(null);
  const [textAction, setTextAction] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const menu = textMenu.current;
    const viewport = container.current, host = scrollingContent.current;
    if (!menu || !viewport || !host || !textAction) return;
    // `left` is in the scrolling content's coordinates, so clamp to the part of it in view.
    const visibleLeft = viewport.getBoundingClientRect().left - host.getBoundingClientRect().left;
    menu.style.left = `${Math.max(visibleLeft + 8, Math.min(textAction.left, visibleLeft + viewport.clientWidth - menu.offsetWidth - 8))}px`;
  }, [textAction]);
  useEffect(() => {
    const reader = content.current;
    const viewport = container.current;
    const host = scrollingContent.current;
    if (!reader || !viewport || !host) return;
    let frame = 0;
    let dragging = false;
    let dragPosition: { left: number; top: number } | null = null;
    const startDrag = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType === "touch") return;
      dragging = true;
      dragPosition = null;
    };
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      update();
    };
    const clear = () => {
      dragPosition = null;
      setTextAction(null);
      savedTextSelection.current = null;
      const selection = window.getSelection();
      if (selection?.anchorNode && reader.contains(selection.anchorNode)) selection.removeAllRanges();
    };
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const selected = !selecting && !cropping && !pinching && !pendingPdfQuote.state && readPdfTextSelection(reader, doc);
        if (!selected) {
          if (!dragging) dragPosition = null;
          setTextAction(null);
          return;
        }
        savedTextSelection.current = selected;
        const bounds = host.getBoundingClientRect();
        // Keep the menu in the same scrolling coordinate space as the selection.
        const live = { left: selected.anchor.left - bounds.left,
          top: Math.max(0, selected.anchor.top - bounds.top - 32) };
        if (dragging) dragPosition ??= live;
        const position = dragPosition ?? live;
        setTextAction(previous => previous?.left === position.left && previous.top === position.top ? previous : position);
      });
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
    document.addEventListener("selectionchange", update);
    window.addEventListener("keydown", key);
    if (!nativeSelectionMenu) {
      reader.addEventListener("pointerdown", startDrag);
      window.addEventListener("pointerup", endDrag, true);
      window.addEventListener("pointercancel", endDrag, true);
      window.addEventListener("blur", endDrag);
    }
    viewport.addEventListener("pointercancel", clear);
    let width = viewport.clientWidth, height = viewport.clientHeight;
    const resize = new ResizeObserver(() => {
      if (width !== viewport.clientWidth || height !== viewport.clientHeight) {
        width = viewport.clientWidth; height = viewport.clientHeight; clear();
      }
    }); resize.observe(viewport);
    const mutations = new MutationObserver(update); mutations.observe(reader, { childList: true, subtree: true });
    update();
    return () => {
      cancelAnimationFrame(frame); clear(); resize.disconnect(); mutations.disconnect();
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("keydown", key);
      reader.removeEventListener("pointerdown", startDrag);
      window.removeEventListener("pointerup", endDrag, true);
      window.removeEventListener("pointercancel", endDrag, true);
      window.removeEventListener("blur", endDrag);
      viewport.removeEventListener("pointercancel", clear);
    };
  }, [doc.id, doc.name, doc.available, selecting, cropping, pinching, pending?.id, zoom, error, nativeSelectionMenu, pendingPdfQuote]);
  useLayoutEffect(() => {
    if (!annotationEditor) return;
    const editor = annotationEditor;
    const reposition = () => {
      const anchors = editor.kind === "existing" ? annotations.annotations.find(annotation => annotation.id === editor.id)?.anchors : editor.anchors;
      const region = anchors?.find(anchor => anchor.page === editor.anchorPage)?.regions[0];
      const page = content.current?.querySelector<HTMLElement>(`[data-pdf-page="${editor.anchorPage}"]`);
      if (!page || !region) return;
      const bounds = page.getBoundingClientRect();
      const position = annotationPosition(new DOMRect(bounds.left + region.x * bounds.width, bounds.top + region.y * bounds.height, region.width * bounds.width, region.height * bounds.height));
      setAnnotationEditor(previous => previous && (previous.left !== position.left || previous.top !== position.top) ? { ...previous, ...position } : previous);
    };
    reposition();
    const viewport = container.current;
    const observer = new ResizeObserver(reposition);
    if (root.current) observer.observe(root.current);
    if (annotationMenu.current) {
      observer.observe(annotationMenu.current);
      const content = annotationMenu.current.querySelector("[data-pdf-comment-content]");
      if (content) observer.observe(content);
    }
    if (viewport) observer.observe(viewport);
    viewport?.addEventListener("scroll", reposition);
    window.addEventListener("resize", reposition);
    return () => { observer.disconnect(); viewport?.removeEventListener("scroll", reposition); window.removeEventListener("resize", reposition); };
  }, [annotationEditor, annotations.annotations, annotationPosition, zoom, showHighlightColors]);
  const annotateText = (kind: "highlight" | "comment", color = highlightColor) => {
    if (preview || selecting || cropping || pinching || pending || writeBlocked || !annotations.ready || !content.current) return;
    const selected = readPdfTextSelection(content.current, doc) ?? (nativeSelectionMenu ? savedTextSelection.current : null);
    if (!selected) return;
    const draft = { anchors: selected.anchors, excerpt: selected.parts.map(part => part.text).join("\n") };
    try {
      if (kind === "highlight") { annotations.create({ kind, ...draft, color }); setAnnotationEditor(null); }
      else setAnnotationEditor({ kind: "new", anchorPage: selected.anchors[0].page, ...draft, ...annotationPosition(selected.anchor) });
      savedTextSelection.current = null;
      window.getSelection()?.removeAllRanges(); setTextAction(null); setShowHighlightColors(false);
    } catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); }
  };
  const highlightArea = (color = highlightColor) => {
    if (annotationEditor?.kind !== "area" || !annotations.ready || writeBlocked) return;
    try { annotations.create({ kind: "highlight", anchors: annotationEditor.anchors, color }); setAnnotationEditor(null); setShowHighlightColors(false); }
    catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); }
  };
  const quoteText = () => {
    const moduleId = doc.moduleId;
    if (!moduleId) return;
    if (selecting || cropping || pinching || pendingPdfQuote.state || !content.current) return;
    const selected = readPdfTextSelection(content.current, doc) ?? (nativeSelectionMenu ? savedTextSelection.current : null);
    if (!selected) { setTextAction(null); return; }
    pendingPdfQuote.setState(previous => previous ?? ({ id: crypto.randomUUID(), kind: "text", moduleId, status: "draft", parts: selected.parts }));
    savedTextSelection.current = null;
    if (nativeSelectionMenu) window.getSelection()?.removeAllRanges();
    setTextAction(null);
  };
  // Keep handlers fresh without unregistering on every selection update.
  const selectionActions = useRef({ quoteText, annotateText, chooseHighlightColor, changeZoom });
  selectionActions.current = { quoteText, annotateText, chooseHighlightColor, changeZoom };
  useEffect(() => {
    if (!nativeSelectionMenu) return;
    return pdfSelectionControls.register((action, color) => {
      const actions = selectionActions.current;
      if (action === "quote") actions.quoteText();
      else if (action === "comment") actions.annotateText("comment");
      else if (action === "highlight") {
        const parsed = color === "purple" ? "primary" : parsePdfAnnotationColor(color);
        if (parsed) actions.chooseHighlightColor(parsed);
        actions.annotateText("highlight", parsed ?? undefined);
      }
    });
  }, [nativeSelectionMenu, doc.id]);
  useEffect(() => {
    if (!nativeSelectionMenu) return;
    let previous = "";
    const update = () => {
      const selected = content.current && !selecting && !cropping && !pinching && !pendingPdfQuote.state && !annotationEditor
        ? readPdfTextSelection(content.current, doc) : null;
      if (selected) savedTextSelection.current = selected;
      const active = !!selected;
      const writable = active && annotations.ready && !writeBlocked;
      const state = { active, canQuote: active, canHighlight: writable, canComment: writable, lastColor: highlightColor === "primary" ? "purple" : highlightColor };
      const json = JSON.stringify(state);
      if (json !== previous) { previous = json; postNativeEvent("pdfSelectionChanged", state); }
    };
    // A fresh touch invalidates the cached selection. Menu taps happen in UIKit,
    // so they can still use the snapshot if WebKit collapses it on dismissal.
    const invalidate = () => { savedTextSelection.current = null; };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", invalidate);
    update();
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", invalidate);
      postNativeEvent("pdfSelectionChanged", { active: false, canQuote: false, canHighlight: false, canComment: false, lastColor: "purple" });
    };
  }, [nativeSelectionMenu, doc.id, doc.name, selecting, cropping, pinching, pending?.id, annotationEditor, annotations.ready, writeBlocked, highlightColor, pendingPdfQuote]);
  const pageRequest = useSelector(pdfPageRequest, state => state);
  useEffect(() => {
    if (pageRequest?.id === doc.id && pages.length) { jump(Math.max(1, Math.min(pages.length, pageRequest.page))); pdfPageRequest.setState(() => null); }
  }, [pageRequest, doc.id, pages.length]);
  // These actions only need PDF availability. Keeping their callbacks stable
  // avoids retaining earlier render scopes when source and PDF change in turns.
  const previewMode = !!preview;
  const toggleSelection = useCallback(() => {
    if (previewMode || cropBusy.current || pendingPdfQuote.state || !loadedPdf.current) return;
    setQuoteError(""); setQuestionCropping(false); setAnnotationArea(false); setSelecting(value => questionCropping || annotationArea || !value);
  }, [questionCropping, annotationArea, previewMode, pendingPdfQuote]);
  const toggleQuestionCrop = useCallback(() => {
    if (!bankEnabled || writeBlocked || cropBusy.current || pendingPdfQuote.state || !loadedPdf.current || questionDraft) return;
    setQuestionCropping(!questionCropping); setAnnotationArea(false); setSelecting(!questionCropping);
  }, [bankEnabled, writeBlocked, questionDraft, questionCropping, pendingPdfQuote]);
  const toggleAnnotate = useCallback(() => {
    if (previewMode) return;
    setQuestionCropping(false); setAnnotationEditor(null); setAnnotationArea(value => !value); setSelecting(!annotationArea);
  }, [annotationArea, previewMode]);
  const openFullscreen = useCallback(() => {
    if (previewMode) return;
    void navigate({ to: "/files/$documentId", params: { documentId: doc.id } }).catch(error => setQuoteError(String(error)));
  }, [doc.id, navigate, previewMode]);
  const openBeside = useCallback(() => {
    if (previewMode || !doc.moduleId) return;
    const finalZoom = finishPinch.current?.() ?? zoomValue.current;
    writePdfView(doc.id, { page: shownPage.current, zoom: finalZoom });
    openPdfPane(doc.moduleId, doc.id);
    void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId } }).catch(error => setQuoteError(String(error)));
  }, [doc.id, doc.moduleId, navigate, previewMode]);
  const showCursorAction = useCallback(() => {
    if (!doc.moduleId) return;
    void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId } }).catch(error => setQuoteError(String(error)));
  }, [doc.moduleId, navigate]);
  useEffect(() => {
    if (worksheetReference || !pdf || pending || cropping) return;
    return registerCommand({ ...action("pdf.select-region"), keywords: ["pdf", "quote"], run: toggleSelection });
  }, [worksheetReference, pdf, pending, cropping, toggleSelection]);
  useEffect(() => {
    if (previewMode || !fullscreen) return;
    return registerCommand({ ...action("pdf.open-beside"), keywords: ["pdf", "note"], run: openBeside });
  }, [fullscreen, previewMode, openBeside]);
  useEffect(() => {
    if (!textAction || annotationEditor || !annotations.ready || writeBlocked) return;
    return registerCommand({ ...action("text.highlight"), id: "pdf.highlight", title: "Highlight selected PDF text", shortcut: formatKeys(action("text.highlight").keys), run: () => selectionActions.current.annotateText("highlight") });
  }, [textAction, annotationEditor, annotations.ready, writeBlocked]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (!acceptsPdfShortcut(event, [root.current, root.current?.closest('[data-pdf-note]') ?? null, fullscreen ? document.getElementById("pdf-toolbar") : null])) return;
      if (matchesShortcut(event, action("pdf.zoom-in").keys) || matchesShortcut(event, action("pdf.zoom-out").keys)) {
        // Leave note-editor zoom/movement keys to the editor beside the PDF.
        if (!acceptsPdfShortcut(event, [root.current, fullscreen ? document.getElementById("pdf-toolbar") : null])) return;
        const delta = matchesShortcut(event, action("pdf.zoom-in").keys) ? 0.1 : -0.1;
        event.preventDefault(); event.stopPropagation(); selectionActions.current.changeZoom((finishPinch.current?.() ?? zoomValue.current) + delta);
      } else if (matchesShortcut(event, action("pdf.go-to-page").keys)) {
        if (!pages.length || !pageInput.current) return;
        event.preventDefault(); event.stopPropagation(); pageInput.current.focus(); pageInput.current.select();
      } else if (matchesShortcut(event, action("pdf.crop-question").keys)) {
        if (!bankEnabled || !pdf || pending || cropping || questionDraft) return;
        event.preventDefault(); event.stopPropagation(); toggleQuestionCrop();
      } else if (matchesShortcut(event, action("pdf.annotate-area").keys)) {
        if (!pdf || pending || cropping || !annotations.ready || writeBlocked) return;
        event.preventDefault(); event.stopPropagation(); toggleAnnotate();
      } else if (!previewMode && !worksheetReference && !fullscreen && matchesShortcut(event, action("pdf.open-fullscreen").keys)) {
        event.preventDefault(); event.stopPropagation(); openFullscreen();
      } else if (matchesShortcut(event, action("text.highlight").keys)) {
        if (annotationEditor || selecting || cropping || pinching || pending || writeBlocked || !annotations.ready || !content.current || !readPdfTextSelection(content.current, doc)) return;
        event.preventDefault(); event.stopPropagation(); selectionActions.current.annotateText("highlight");
      } else if (matchesShortcut(event, action("pdf.select-region").keys)) {
        if (worksheetReference || !pdf || pending || cropping) return;
        event.preventDefault(); event.stopPropagation(); toggleSelection();
      } else if (!previewMode && fullscreen && matchesShortcut(event, action("pdf.open-beside").keys)) {
        event.preventDefault(); event.stopPropagation(); openBeside();
      } else if (fullscreen && pending?.moduleId === doc.moduleId && pending.status === "draft" && matchesShortcut(event, action("pdf.quote.insert").keys)) {
        event.preventDefault(); event.stopPropagation(); showCursorAction();
      }
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [fullscreen, previewMode, worksheetReference, pdf, pending, cropping, doc, toggleSelection, toggleQuestionCrop, toggleAnnotate, openFullscreen, openBeside, showCursorAction, annotationEditor, selecting, pinching, writeBlocked, annotations.ready, bankEnabled, questionDraft, pages.length]);
  useEffect(() => {
    if (!fullscreen || pending?.moduleId !== doc.moduleId || pending.status !== "draft") return;
    return registerCommand({ ...action("pdf.quote.insert"), keywords: ["pdf", "quote", "cursor"], run: showCursorAction });
  }, [fullscreen, pending?.moduleId, pending?.status, doc.moduleId, showCursorAction]);
  const activeSet = useMemo(() => new Set(active), [active]);

  const pageCount = pages.length || doc.pageCount || 0;
  const pointSource = (target: EventTarget | null, clientX: number, clientY: number) => {
    if (!preview?.onPoint || !(target instanceof Element)) return false;
    const page = target.closest<HTMLElement>("[data-pdf-page]");
    if (!page) return false;
    const bounds = page.getBoundingClientRect();
    preview.onPoint({ page: Number(page.dataset.pdfPage), x: (clientX - bounds.left) / zoom, y: (clientY - bounds.top) / zoom });
    return true;
  };
  return <div onDoubleClick={event => { pointSource(event.target, event.clientX, event.clientY); }} onTouchStart={event => {
    if (!preview?.onPoint) return;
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
    if (event.key === "Escape" && annotationEditor?.kind === "area") setAnnotationEditor(null);
    const key = event.nativeEvent;
    const step = matchesShortcut(key, "ArrowRight") ? 1 : matchesShortcut(key, "ArrowLeft") ? -1 : 0;
    if (!step || !pages.length || !acceptsPdfShortcut(key, [root.current, fullscreen ? document.getElementById("pdf-toolbar") : null])) return;
    event.preventDefault();
    const page = shownPage.current + step;
    if (page >= 1 && page <= pages.length) jump(page);
  }} className="pdf-viewer @container/pdf relative flex h-full min-h-0 min-w-0 flex-col bg-background">
    {annotationEditor?.kind === "area" && <div ref={annotationMenu} role="group" aria-label="PDF area actions" className={`${surfaceClass} pdf-floating-menu absolute z-30 w-max max-w-[calc(100%-1rem)] overflow-y-auto p-1`} style={{ left: annotationEditor.left, top: annotationEditor.top, maxHeight: `calc(100% - ${annotationEditor.top + 8}px)` }}>
      <div className="flex flex-wrap items-center justify-center gap-0.5">
        <button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-label="Highlight area" disabled={!annotations.ready || writeBlocked} onClick={() => highlightArea()}><Highlighter className="@max-[23rem]/pdf:hidden" aria-hidden="true" />Highlight</button>
        <ToolButton size="icon-xs" label="Highlight colour" pressed={showHighlightColors} aria-expanded={showHighlightColors} disabled={!annotations.ready || writeBlocked} onClick={() => setShowHighlightColors(value => !value)}>
          <span className="size-2 rounded-full" style={{ backgroundColor: pdfHighlightColors[highlightColor].value }} /><ChevronDown className="size-3" />
        </ToolButton>
        <button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-label="Comment on area" disabled={!annotations.ready || writeBlocked} onClick={() => setAnnotationEditor({ ...annotationEditor, kind: "new" })}><MessageSquare className="@max-[23rem]/pdf:hidden" aria-hidden="true" />Comment</button>
        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
        <ToolButton size="icon-xs" className="pdf-menu-close" label="Cancel area annotation" onClick={() => setAnnotationEditor(null)}><X /></ToolButton>
      </div>
      {showHighlightColors && <div className="mt-1 px-1"><PdfHighlightColors color={highlightColor} disabled={!annotations.ready || writeBlocked} onChange={color => { chooseHighlightColor(color); highlightArea(color); }} /></div>}
    </div>}
    {annotationEditor && annotationEditor.kind !== "area" && (() => {
      const existing = annotationEditor.kind === "existing" ? annotations.annotations.find(annotation => annotation.id === annotationEditor.id) : undefined;
      if (annotationEditor.kind === "existing" && !existing) return null;
      return <PdfAnnotationPopover menuRef={annotationMenu} key={annotationEditor.kind === "existing" ? annotationEditor.id : "new"} position={annotationEditor} color={existing?.color ?? highlightColor} onColorChange={existing ? color => { if (!annotations.updateColor({ id: existing.id, color })) throw new Error("This annotation has been deleted."); chooseHighlightColor(color); } : undefined} body={existing?.body ?? ""} required={existing ? existing.kind === "comment" : true} disabled={!annotations.ready || writeBlocked} saving={annotations.saving} persistenceError={annotations.error} onRetry={annotations.retry} onClose={() => setAnnotationEditor(null)} onSave={(body, base) => {
        if (writeBlocked || !annotations.ready) throw new Error("Annotation writes are suspended.");
        if (annotationEditor.kind === "existing") {
          if (!annotations.updateComment({ id: annotationEditor.id, body, base })) throw new Error("This annotation has been deleted.");
        } else {
          annotations.create({ kind: "comment", anchors: annotationEditor.anchors, excerpt: annotationEditor.excerpt, body, color: highlightColor });
        }
        setAnnotationEditor(null);
      }} onDelete={existing ? () => { annotations.remove(existing.id); setAnnotationEditor(null); } : undefined} />;
    })()}
    {!preview && (!annotations.ready || annotations.saving || annotations.error) && <div className="absolute bottom-3 right-3 z-30 max-w-64 rounded floating-surface p-2 text-xs shadow" role={annotations.error ? "alert" : "status"}>
      {annotations.error || (annotations.saving ? "Saving annotations…" : "Loading annotations…")}
      {annotations.error && <button type="button" className="ml-2 underline" disabled={writeBlocked} onClick={() => { try { annotations.retry(); } catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); } }}>Retry annotations</button>}
    </div>}
    {detectingQuestions && bankEnabled && doc.moduleId && pdf && <QuestionDetectDialog pdf={pdf} moduleId={doc.moduleId} documentId={doc.id} onClose={() => setDetectingQuestions(false)} />}
    {bankEnabled && doc.moduleId && questionDraft && <QuestionCropDialog moduleId={doc.moduleId} draft={questionDraft} onClose={() => setQuestionDraft(null)} onSaved={() => { setQuestionCropping(true); setAnnotationArea(false); setSelecting(true); }} />}
    {!nativeTools && <ReaderTools fullscreen={fullscreen} leading={leading} trailing={trailing}>
      {(!IS_IPAD || pageCount > 1) && <div className="pdf-page-picker flex shrink-0 items-center gap-1 text-xs tabular-nums"><IconTooltip label="Go to page" hint={formatKeys(action("pdf.go-to-page").keys)}><input ref={pageInput} aria-label="Page number" inputMode={IS_IOS ? "numeric" : undefined} disabled={!pages.length} className="rounded bg-transparent px-1 text-center focus:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" style={{ width: `calc(${Math.max(2, String(pageCount).length)}ch + 0.5rem)` }} value={input} onInput={event => setInput(event.currentTarget.value)} onBlur={() => setInput(String(current))} onKeyDown={event => {
        if (event.key !== "Enter") return;
        const page = parsePage(event.currentTarget.value, pages.length); if (page !== null) jump(page); else setInput(String(current));
      }} /></IconTooltip><span className="whitespace-nowrap text-muted-foreground">/ {pageCount || "?"}</span></div>}
      <span aria-hidden="true" className="pdf-tool-divider hidden" />
      <DocumentZoom percent={Math.round(zoom * 100)} canDecrease={!!pdf && zoom > 0.25} canIncrease={!!pdf && zoom < 3}
          outHint={formatKeys(action("pdf.zoom-out").keys)} inHint={formatKeys(action("pdf.zoom-in").keys)}
          decrease={() => changeZoom((finishPinch.current?.() ?? zoom) - 0.1)}
          increase={() => changeZoom((finishPinch.current?.() ?? zoom) + 0.1)} />
      <span aria-hidden="true" className="pdf-tool-divider hidden" />
      {!worksheetReference && <ToolButton hint={formatKeys(action("pdf.select-region").keys)} label="Quote region" pressed={selecting && !annotationArea && !questionCropping} disabled={!!pending || cropping || !pdf} onClick={toggleSelection}><SquareDashedMousePointer /></ToolButton>}
      {bankEnabled && <ToolButton label="Crop question" hint={formatKeys(action("pdf.crop-question").keys)} pressed={questionCropping} disabled={!!pending || cropping || !pdf || !!questionDraft} onClick={toggleQuestionCrop}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3" />
          <path d="M9.5 9a2.5 2.5 0 0 1 5 .5c0 1.5-2.5 2-2.5 3.5" />
          <path d="M12 16h.01" />
        </svg>
      </ToolButton>}
      <ToolButton label="Annotate area" hint={formatKeys(action("pdf.annotate-area").keys)} pressed={annotationArea} disabled={!!pending || cropping || !pdf || !annotations.ready || writeBlocked} onClick={toggleAnnotate}><Highlighter /></ToolButton>
      {find.button}
      {fullscreen && <ToolButton label="Open beside note" hint={formatKeys(action("pdf.open-beside").keys)} onClick={openBeside}>
        {/* The small arrow says this moves the PDF into the note's side panel. */}
        <span className="relative"><PanelRight /><ArrowUpRight strokeWidth={3} className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-background" /></span>
      </ToolButton>}
    </ReaderTools>}
    {nativeTools && !preview && <div className="native-pdf-find-launcher flex justify-end">{find.button}</div>}
    {find.bar}
    {(selecting || cropping || quoteError || (fullscreen && pending?.moduleId === doc.moduleId)) && <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex max-h-[calc(100%-1.5rem)] justify-center">
      <div className="pdf-hint pointer-events-auto flex min-w-0 max-w-sm flex-wrap items-center gap-2 overflow-y-auto rounded-lg floating-surface p-2 text-xs shadow-md [overflow-wrap:anywhere]" role="status">
        {selecting && !pending && <><span className="min-w-0 flex-1">{questionCropping ? "Drag around the question or part" : annotationArea ? "Drag to highlight or comment on an area" : "Drag to select a quote"}</span>{questionCropping && <Button size="xs" variant="secondary" disabled={!pdf || writeBlocked} onClick={() => { cancelSelection(); setDetectingQuestions(true); }}>Detect questions</Button>}<ToolButton size="icon-xs" className="pdf-menu-close" label="Exit selection" onClick={cancelSelection}><X /></ToolButton></>}
        {cropping && "Preparing quote"}{quoteError && <span role="alert">{quoteError}</span>}
        {fullscreen && pending?.moduleId === doc.moduleId && <>{pending.status === "draft" ? "Quote ready" : pending.status === "saving" ? "Saving quote" : "Quote needs attention"}<IconTooltip label="Insert at cursor" hint={formatKeys(action("pdf.quote.insert").keys)}><Button size="xs" aria-keyshortcuts="Meta+Enter Control+Enter" disabled={pending.status !== "draft"} onClick={showCursorAction}>Insert at cursor</Button></IconTooltip>{pending.status === "draft" && <Button size="xs" variant="ghost" onClick={() => pendingPdfQuote.setState(current => current?.id === pending.id && current.status === "draft" ? null : current)}>Discard</Button>}</>}
      </div>
    </div>}
    {!preview && !doc.available ? <div className="m-auto grid gap-2 p-6 text-center text-sm text-muted-foreground"><p>Downloading from your other devices</p><p>{(doc.size / 1024 / 1024).toFixed(1)} MB</p></div> : error ? <p role="alert" className="m-auto min-h-0 max-w-full overflow-y-auto p-4 text-sm text-destructive [overflow-wrap:anywhere]">{error}</p> : <div ref={container} tabIndex={0} className="pdf-viewport min-h-0 flex-1 overflow-auto overscroll-contain" style={{ overflowAnchor: "none" }} onScroll={scheduleMeasure}>
      {!pages.length && <p className="p-8 text-center text-sm text-muted-foreground">Loading PDF</p>}
      <div ref={scrollingContent} className="relative">
        <div ref={content} className="grid min-w-full w-max justify-items-center gap-4 pb-4">{sizes.map((size, index) => <PdfPage retryPage={failed.has(index) ? retry : undefined} onRendered={preview ? previewRendered : undefined} background={!!preview} highlight={preview?.highlight?.page === index + 1 ? preview.highlight : undefined} find={find} key={index} page={pages[index]} pageNumber={index + 1} width={size.width} height={size.height} zoom={zoom} active={activeSet.has(index)} annotations={preview ? [] : annotations.annotations} onAnnotationOpen={openAnnotation} quoteRegions={worksheetReference ? undefined : quoteRegions.get(index + 1)} onQuoteNavigate={navigateToQuote} quoteNavigationDisabled={selecting || cropping || pinching} selecting={selecting && !pending && !cropping && !pinching} onCancel={cancelSelection} onSelect={selectRegion} />)}</div>
        {!preview && !nativeSelectionMenu && textAction && !annotationEditor && !pending && !selecting && !cropping && !pinching && <div ref={textMenu} role="group" aria-label="PDF text actions" className={`${surfaceClass} pdf-floating-menu absolute z-30 w-max max-w-[calc(100%-1rem)] p-1`} style={textAction}>
          <div className="flex items-center gap-0.5 overflow-x-auto">
            {!worksheetReference && <button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-label="Quote text" onPointerDown={event => event.preventDefault()} onClick={quoteText}><Quote aria-hidden="true" />Quote</button>}
            <IconTooltip label="Highlight" hint={formatKeys(action("text.highlight").keys)}><button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-keyshortcuts="Meta+Shift+H Control+Shift+H" disabled={!annotations.ready || writeBlocked} onPointerDown={event => event.preventDefault()} onClick={() => annotateText("highlight")}><Highlighter aria-hidden="true" />Highlight</button></IconTooltip>
            <ToolButton size="icon-xs" label="Highlight colour" pressed={showHighlightColors} aria-expanded={showHighlightColors} disabled={!annotations.ready || writeBlocked} onPointerDown={event => event.preventDefault()} onClick={() => setShowHighlightColors(value => !value)}>
              <span className="size-2 rounded-full" style={{ backgroundColor: pdfHighlightColors[highlightColor].value }} /><ChevronDown className="size-3" />
            </ToolButton>
            <button type="button" className={cn(menuRowClass, "w-auto shrink-0")} disabled={!annotations.ready || writeBlocked} onPointerDown={event => event.preventDefault()} onClick={() => annotateText("comment")}><MessageSquare aria-hidden="true" />Comment</button>
          </div>
          {showHighlightColors && <div className="mt-1 px-1"><PdfHighlightColors color={highlightColor} disabled={!annotations.ready || writeBlocked} onChange={color => { chooseHighlightColor(color); annotateText("highlight", color); }} /></div>}
        </div>}
      </div>
    </div>}
  </div>;
}
