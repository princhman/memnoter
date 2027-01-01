import { highlight, usePassage } from "@/lib/agent/citation";
import { DocumentZoom } from "./document-zoom";
import { PdfPageFailure, usePdfPageRequests } from "./pdf-page-requests";
import { PDF_CANVAS_MARGIN, PdfCanvasLayer, writingMargin, pdfTextBoxWidth, type PdfCanvasTool, type CanvasActions } from "./pdf-canvas-layer";
import { Popover } from "@base-ui/react/popover";
import { COLORS, InkChoices, InkDot } from "./ink-choices";
import { type PdfCanvasMark, type PdfCanvasMarkInput, type PdfTextBoxPatch } from "@/lib/pdf-canvas-marks";
import { toast } from "sonner";
import { registerQuestionCrop, useBankGate, type CropDraft } from "@/lib/question-bank";
import { QuestionCropDialog } from "./question-crop-dialog";
import { QuestionDetectDialog } from "./question-detect-dialog";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { usePdfFind, PdfFindHighlights } from "./pdf-find";
import { IS_MAC, IS_IOS, IS_IPAD } from "@/lib/platform";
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
import { createPortal, flushSync } from "react-dom";
import { setModulePage } from "@/lib/store";
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import { takePreparedPdf } from "@/lib/pdf-open";
import { loadReaderPdf } from "@/lib/pdf-loading";
import "pdfjs-dist/web/pdf_viewer.css";
import { Pen, Eraser, Type, Hand, Undo2, Redo2, SquareDashedMousePointer, Highlighter, MessageSquare, Quote, ChevronDown, X } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { setDocumentPageCount, type DocumentRecord } from "@/lib/documents";
import { capabilities, isNativeHost, isTauri, listen, postNativeEvent } from "@/lib/backend";
import { parsePage, readPdfView, writePdfView, visiblePages } from "@/lib/pdf-state";
import { documentsKey } from "@/lib/use-documents";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import { pdfPageRequest } from "@/lib/pdf-pane";
import type { PdfPaneOrigin } from "@/lib/pdf-destinations";
import { setNativeEditorHistory } from "@/lib/native-history";
import { registerCommand } from "@/lib/commands";
import type { Passage } from "@/lib/pdf-speech";
import { ReadAloud } from "./read-aloud";
import { ToolButton } from "./ui/tool-button";
import { PdfRegionSelection } from "./pdf-region-selection";
import { cropPdfCanvas, type PdfRegion } from "@/lib/pdf-quote";
import { pdfMathPending, PDF_SELECTION_EVENT, readPdfTextSelection } from "@/lib/pdf-text-selection";
import { usePdfGlide } from "@/lib/use-pdf-glide";
import type { PdfSelectionController } from "textglide";
import { pdfReaderControls, type PdfReaderActions } from "@/lib/pdf-reader-controls";
import { pdfQuoteStore } from "@/lib/pending-pdf-quote";
import { useSelector } from "@tanstack/react-store";
import { cn } from "@/lib/utils";
import { menuRowClass, surfaceClass } from "./ui/surface";
import { Button } from "./ui/button";
import { PdfViewDestination } from "./pdf-view-destination";
import { useDocumentDestinations } from "./use-document-destinations";

const PAGE_GAP = 8;
const pdfToolActions = {
  read: "pdf.tool.select", pen: "pdf.tool.pen", text: "pdf.tool.text",
  pan: "pdf.tool.pan", eraser: "pdf.tool.eraser",
} as const satisfies Record<PdfCanvasTool, string>;
const pdfTools = Object.keys(pdfToolActions) as PdfCanvasTool[];
const pdfShortcutHint = (id: string) => formatKeys(action(id).keys);
const pdfShortcutOverlays = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const pdfShortcutFields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"]';

function pdfShortcutOverlayOpen() {
  return Array.from(document.querySelectorAll(pdfShortcutOverlays)).some(element => element.getClientRects().length > 0);
}
type ZoomAnchor = { page: number; x: number; y: number; clientX: number; clientY: number };
const minimumPdfZoom = (viewportWidth: number, pageWidth: number) => IS_IOS && !IS_IPAD ? 0.25
  : Math.max(0.25, Math.min(3, viewportWidth / (pageWidth + 2 * writingMargin(pageWidth))));
const clampZoom = (value: number, minimum: number) => Math.max(minimum, Math.min(3, Math.round(value * 1e6) / 1e6));
type PageText = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
type Size = { width: number; height: number };

const pinchRenderers = new WeakMap<HTMLCanvasElement, (scale: number) => void>();

// Memoized: scrolling re-renders the viewer, but a page only redraws when it
// arrives, the zoom changes, or it enters or leaves the render window.
const PdfPage = memo(function PdfPage({ speech, retryPage, page, pageNumber, width, height, zoom, active, selecting, annotations, onAnnotationOpen, quoteRegions, quoteNavigationDisabled, onQuoteNavigate, onSelect, onCancel, find, canvasMarks, glide }: { speech?: Passage; glide: PdfSelectionController | null; retryPage?: (index: number) => void; canvasMarks: { tool: PdfCanvasTool; color: string; inkWidth: number; marks: PdfCanvasMark[]; actions: CanvasActions; disabled: boolean }; find: ReturnType<typeof usePdfFind>; page?: PDFPageProxy; pageNumber: number; width: number; height: number; zoom: number; active: boolean; selecting: boolean; annotations: readonly PdfAnnotation[]; onAnnotationOpen: (id: string, bounds: DOMRect, page: number) => void; quoteRegions?: readonly PdfQuoteRegion[]; quoteNavigationDisabled: boolean; onQuoteNavigate: (quoteId: string, sourceModuleId?: string) => void; onSelect: (canvas: HTMLCanvasElement, region: PdfRegion, pageNumber: number, rotation: number) => void; onCancel: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderScale = useRef<((scale: number) => Promise<void>) | undefined>(undefined);
  const text = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState<{ page: PDFPageProxy; zoom: number; content: PageText; textDivs: HTMLElement[] } | null>(null);
  const live = active && !!page;
  const spoken = useMemo(() => speech ? [speech] : [], [speech]);
  const findMatches = useMemo(() => find.matches.filter(match => match.page === pageNumber), [find.matches, pageNumber]);
  useLayoutEffect(() => {
    const target = canvas.current;
    if (!live || !page || !target) return;
    let disposed = false;
    const density = window.devicePixelRatio || 1;
    let pending: { width: number; promise: Promise<void> } | undefined;
    let cancelPaint: (() => void) | undefined;
    let painted = false;
    const paint = async (viewport: ReturnType<PDFPageProxy["getViewport"]>, ratio: number) => {
      // Keep the displayed bitmap while PDF.js draws the new resolution.
      const bitmap = document.createElement("canvas");
      bitmap.width = Math.ceil(viewport.width * ratio);
      bitmap.height = Math.ceil(viewport.height * ratio);
      try {
        const render = page.render({ canvas: bitmap, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
        cancelPaint = () => render.cancel();
        await render.promise;
        if (disposed) return;
        target.width = bitmap.width; target.height = bitmap.height;
        const context = target.getContext("2d");
        if (!context) throw new Error("PDF canvas is unavailable");
        context.drawImage(bitmap, 0, 0);
        painted = true;
      } finally { bitmap.width = 0; bitmap.height = 0; }
    };
    const start = (viewport: ReturnType<PDFPageProxy["getViewport"]>, ratio: number) => {
      cancelPaint?.();
      const promise = paint(viewport, ratio).finally(() => {
        if (pending?.promise === promise) pending = undefined;
      });
      pending = { width: Math.ceil(viewport.width * ratio), promise };
      return promise;
    };
    renderScale.current = scale => {
      const viewport = page.getViewport({ scale });
      const required = Math.ceil(viewport.width * density);
      const fits = (width: number) => IS_IPAD && width >= required && width <= required * 2;
      if (pending && fits(pending.width)) return pending.promise;
      if (painted && fits(target.width)) {
        cancelPaint?.();
        pending = undefined;
        return Promise.resolve();
      }
      const ratio = IS_IPAD ? Math.max(density, Math.min(1.5 * density, Math.sqrt(5_000_000 / (viewport.width * viewport.height)))) : density;
      return start(viewport, ratio);
    };
    // Only the sheet under the fingers gets speculative work. Keep its job
    // through pinch-end when it already covers the committed resolution.
    let latest = 0;
    const sharpen = (scale: number) => {
      latest = scale;
      if (disposed || pending || !painted) return;
      const viewport = page.getViewport({ scale: Math.min(3, scale * 1.35) });
      const ratio = Math.min(density, Math.sqrt(9_000_000 / (viewport.width * viewport.height)));
      if (target.width >= viewport.width * ratio * .98 || target.width >= page.getViewport({ scale }).width * density * 1.05) return;
      void start(viewport, ratio).then(() => {
        if (latest > scale) sharpen(latest);
      }).catch(() => { /* The committed render handles failures. */ });
    };
    if (IS_IPAD) pinchRenderers.set(target, sharpen);
    return () => {
      disposed = true;
      cancelPaint?.();
      pinchRenderers.delete(target);
      renderScale.current = undefined;
    };
  }, [page, live]);
  useLayoutEffect(() => {
    const layer = text.current;
    if (!live || !page || !layer || !renderScale.current) return;
    let disposed = false;
    setReady(null); setError("");
    const viewport = page.getViewport({ scale: zoom });
    const nextText = document.createElement("div");
    let textLayer: TextLayer | undefined;
    const drawText = async () => {
      const content = await page.getTextContent();
      if (disposed) return null;
      textLayer = new TextLayer({ textContentSource: content, container: nextText, viewport });
      await textLayer.render();
      return { content, textDivs: textLayer.textDivs };
    };
    void Promise.all([renderScale.current(zoom), drawText()]).then(([, drawn]) => {
      if (disposed || !drawn) return;
      layer.style.cssText = nextText.style.cssText;
      layer.replaceChildren(...nextText.childNodes);
      setReady({ page, zoom, ...drawn });
    }).catch(error => { if (!disposed) setError(String(error)); });
    return () => { disposed = true; textLayer?.cancel(); };
  }, [page, zoom, live]);
  useEffect(() => {
    const layer = text.current;
    const pageElement = layer?.parentElement;
    if (!glide || !live || !layer || !pageElement || ready?.page !== page || ready.zoom !== zoom) return;
    // After leaving the render window, `ready` briefly describes the old layer.
    if (ready.textDivs.length && !layer.childElementCount) return;
    return glide.registerPage({ page: pageNumber, pageElement, textLayer: layer, canvas: canvas.current,
      items: ready.content.items.filter(item => "str" in item), styles: ready.content.styles, textDivs: ready.textDivs });
  }, [glide, live, page, pageNumber, zoom, ready]);
  const marks = canvasMarks.marks.filter(mark => mark.page === pageNumber);
  const drawing = canvasMarks.tool !== "read" && canvasMarks.tool !== "pan";
  return <div data-pdf-page={pageNumber} className="relative shrink-0" style={{ width, height }}>
    <div className="pdf-page relative bg-white shadow-sm" style={{ width, height, "--scale-factor": zoom, "--total-scale-factor": zoom * (page?.userUnit ?? 1) } as React.CSSProperties}>
    {live && <><canvas ref={canvas} className="absolute inset-0 size-full" /><div ref={text} className="textLayer" /></>}
    {live && <PdfFindHighlights layer={text} matches={findMatches} selected={find.selected} ready={ready} />}
    {live && speech && speech.start >= 0 && <PdfFindHighlights speech layer={text} matches={spoken} selected={speech} ready={ready} />}
    {live && <PdfAnnotationLayer annotations={annotations} pageNumber={pageNumber} disabled={quoteNavigationDisabled} onOpen={onAnnotationOpen} />}
    {live && <PdfQuoteRegions regions={quoteRegions} disabled={quoteNavigationDisabled} onNavigate={onQuoteNavigate} />}
    {live && ready && ready.page === page && ready.zoom === zoom && selecting && <PdfRegionSelection key={zoom} onCancel={onCancel} onSelect={region => { if (canvas.current) onSelect(canvas.current, region, pageNumber, page?.rotate ?? 0); }} />}
    {retryPage && <PdfPageFailure page={pageNumber} retry={retryPage} />}
    {error && <p role="alert" className="relative bg-background p-2 text-sm text-destructive">{error}</p>}
    </div>
    {(drawing || marks.length > 0) && <PdfCanvasLayer zoom={zoom} page={pageNumber} width={width} height={height} {...canvasMarks} disabled={canvasMarks.disabled || !page} marks={marks} />}
  </div>;
});

// Full screen puts the tools in the app header; the pane gets one slim row,
// with the pane's own controls on either side of them.
function ReaderTools({ children, fullscreen, leading, trailing }: { children: ReactNode; fullscreen: boolean; leading?: ReactNode; trailing?: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (fullscreen) setTarget(document.getElementById("pdf-toolbar")); }, [fullscreen]);
  if (fullscreen) return target && createPortal(children, target);
  return <div className={`pdf-reader-tools flex shrink-0 items-center gap-1 border-b bg-background px-1.5 ${IS_IOS ? "h-9" : "@container min-h-9 flex-wrap justify-end py-0.5"}`}>
    <div className={`pdf-reader-leading flex min-w-0 flex-1 items-center gap-1 ${!IS_IOS && leading ? "min-w-[min(100%,6rem)] @max-[23rem]:basis-full" : ""}`}>{leading}</div><div className="pdf-reader-controls contents">{children}</div>{trailing && <div className="pdf-reader-trailing contents">{trailing}</div>}
  </div>;
}

function PdfToolGroup({ children, divided = false }: { children: ReactNode; divided?: boolean }) {
  return <div className={IS_IOS ? "contents" : `flex shrink-0 items-center gap-0.5 @max-[23rem]:[&>button]:size-6 ${
    divided ? "before:mr-0.5 before:h-4 before:w-px before:bg-border/60" : ""
  }`}>{children}</div>;
}

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** With `nativeTools`, the host draws the reader's tools (pdfReaderControls). */
export function PdfViewer({ doc, fullscreen = false, filesPreview = false, notePane = false, quoteInNote: showQuoteNavigation, leading, trailing, initialPage, paneModuleId, originPane, nativeTools = false, worksheetReference = false }: { doc: DocumentRecord; fullscreen?: boolean; filesPreview?: boolean; notePane?: boolean; quoteInNote?: boolean; leading?: ReactNode; trailing?: ReactNode; initialPage?: number; paneModuleId?: string; originPane?: PdfPaneOrigin; nativeTools?: boolean; worksheetReference?: boolean }) {
  const moduleId = doc.moduleId;
  const quoteModuleId = paneModuleId ?? moduleId;
  const questionsEnabled = useBankGate();
  const bankEnabled = questionsEnabled && !!moduleId && !worksheetReference;
  const [questionCropping, setQuestionCropping] = useState(false);
  const [questionDraft, setQuestionDraft] = useState<CropDraft | null>(null);
  useEffect(() => () => { if (questionDraft) URL.revokeObjectURL(questionDraft.url); }, [questionDraft]);
  const [detectingQuestions, setDetectingQuestions] = useState(false);
  useEffect(() => { setQuestionDraft(null); setQuestionCropping(false); setDetectingQuestions(false); }, [doc.id]);
  const nativeSelectionMenu = nativeTools && isNativeHost();
  // Native workspaces keep their note editor and its quote controls mounted.
  const quoteInNote = showQuoteNavigation ?? (fullscreen && !!moduleId);
  const savedTextSelection = useRef<ReturnType<typeof readPdfTextSelection>>(null);
  const client = useQueryClient();
  const quoteRegions = usePdfQuoteRegions(doc.moduleId, doc.id, paneModuleId);
  const navigateToQuote = usePdfQuoteNavigation(doc.moduleId);
  const root = useRef<HTMLDivElement>(null);
  usePassage(doc.id, ({ page, text }) => highlight(root.current?.querySelector(`[data-pdf-page="${page}"] .textLayer`), text));
  const pageInput = useRef<HTMLInputElement>(null);
  const [selecting, setSelecting] = useState(false);
  const annotations = usePdfAnnotations(doc.id);
  const [canvasTool, setCanvasTool] = useState<PdfCanvasTool>("read");
  const showAnnotationSaving = !IS_IPAD && annotations.saving && canvasTool !== "text";
  const ipadDrawing = useRef(false);
  ipadDrawing.current = IS_IPAD && (canvasTool === "pen" || canvasTool === "eraser");
  const [inkColor, setInkColor] = useState(COLORS[0].value);
  const [inkWidth, setInkWidth] = useState(2.5);
  type CanvasEdit = { id: string; input: PdfCanvasMarkInput; kind: "create" | "remove" }
    | { id: string; kind: "geometry"; before: PdfTextBoxPatch; after: PdfTextBoxPatch };
  const undo = useRef<CanvasEdit[]>([]);
  const redo = useRef<typeof undo.current>([]);
  const [, updateHistory] = useState(0);
  const canvasActions = useMemo<CanvasActions>(() => ({
    create(input) { const id = annotations.createMark(input); undo.current.push({ id, input, kind: "create" }); redo.current = []; updateHistory(n => n + 1); return id; },
    remove(mark) { const current = annotations.removeMark(mark.id); undo.current.push({ id: mark.id, input: current ?? mark, kind: "remove" }); redo.current = []; updateHistory(n => n + 1); },
    update(id, patch) {
      annotations.updateTextBox(id, patch);
      for (const entry of undo.current) if (entry.id === id && entry.kind !== "geometry" && entry.input.kind === "text") entry.input = { ...entry.input, ...patch };
    },
    reshape(id, before, after) {
      if (before.x === after.x && before.y === after.y && before.width === after.width) return;
      annotations.updateTextBox(id, after);
      undo.current.push({ kind: "geometry", id, before, after });
      redo.current = [];
      updateHistory(n => n + 1);
    },
  }), [annotations.createMark, annotations.removeMark, annotations.updateTextBox]);
  const history = useCallback((back: boolean) => {
    const from = back ? undo : redo;
    const to = back ? redo : undo;
    const entry = from.current.pop();
    if (!entry) return;
    if (entry.kind === "geometry") {
      annotations.updateTextBox(entry.id, back ? entry.before : entry.after);
    } else if ((entry.kind === "create") === back) {
      const current = annotations.removeMark(entry.id);
      if (current) entry.input = current;
    }
    else {
      const previous = entry.id;
      const id = annotations.createMark(entry.input);
      for (const stack of [undo.current, redo.current]) for (const pending of stack) if (pending.id === previous) pending.id = id;
      entry.id = id;
    }
    to.current.push(entry); updateHistory(n => n + 1);
  }, [annotations.createMark, annotations.removeMark, annotations.updateTextBox]);
  useEffect(() => { setCanvasTool("read"); undo.current = []; redo.current = []; }, [doc.id]);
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
  const choosingQuestionCrop = bankEnabled && questionCropping && (selecting || cropping);
  useEffect(() => {
    if (moduleId && choosingQuestionCrop) return registerQuestionCrop(moduleId, doc.id);
  }, [moduleId, doc.id, choosingQuestionCrop]);
  const [quoteError, setQuoteError] = useState("");
  const pendingPdfQuote = pdfQuoteStore(quoteModuleId);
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
    if (!quoteModuleId || cropBusy.current || pendingPdfQuote.state) return;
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
      if (pendingPdfQuote.state) throw new Error("Another quote is waiting. Finish it, then select this region again.");
      pendingPdfQuote.setState(previous => previous ?? ({ id: crypto.randomUUID(), kind: "image", moduleId: quoteModuleId, file: new File([blob], `${doc.name}, page ${page}.png`, { type: "image/png" }),
        source: { documentId: doc.id, name: doc.name, page, region }, status: "draft" }));
    } catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); setSelecting(!pendingPdfQuote.state); }
    finally { cropBusy.current = false; setCropping(false); }
  }, [doc.id, quoteModuleId, doc.name, annotationArea, annotationPosition, questionCropping, bankEnabled]);
  const navigate = useNavigate();
  const [saved] = useState(() => readPdfView(doc.id));
  const [zoom, setZoom] = useState(saved.zoom);
  // On the computer a PDF opens at the pane's full width, and keeps fitting it
  // as the pane resizes, until the reader zooms.
  const fitOnOpen = !IS_IOS;
  const followPane = useRef(fitOnOpen || (IS_IPAD && nativeTools && (!fullscreen || filesPreview) && !saved.hasZoom));
  const [visibleWidth, setVisibleWidth] = useState(0);
  const [minimumZoom, setMinimumZoom] = useState(0.25);
  const zoomFloor = useRef(minimumZoom);
  zoomFloor.current = minimumZoom;
  const [pinching, setPinching] = useState(false);
  const zoomValue = useRef(zoom);
  zoomValue.current = zoom;
  // Set while a narrower pane shows the page smaller than the saved zoom. That
  // zoom stays saved for its own pane, until another one is picked here.
  const fitting = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const previewPages = useRef<{ element: HTMLElement; gapOffset: number }[]>([]);
  const pinchActive = useRef(false);
  const zoomAnchor = useRef<ZoomAnchor | null>(null);
  const finishPinch = useRef<(() => number) | null>(null);
  const [current, setCurrent] = useState(saved.page);
  const [input, setInput] = useState(String(saved.page));
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  // Pages load as they come into view; until then they take page one's size.
  const [base, setBase] = useState<Size>({ width: 612, height: 792 });
  const [active, setActive] = useState<number[]>([]);
  const { pages, resetPages, failed, retry } = usePdfPageRequests(pdf, active);
  const [error, setError] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const frame = useRef(0);
  const shownPage = useRef(saved.page);
  const pageJump = useRef<{ page: number; scrollTop: number; vertical: number } | null>(null);

  useEffect(() => {
    restored.current = false; pageJump.current = null; setPdf(null); resetPages(); setError(""); setSelecting(false);
    if (!doc.available) { requestSyncedFile(doc.id); return; }
    let disposed = false;
    const abort = new AbortController();
    let loading: Awaited<ReturnType<typeof loadReaderPdf>> | undefined;
    void (async () => {
      // Let Strict Mode dispose its probe before claiming the one-shot read.
      if (import.meta.env.DEV) await Promise.resolve();
      if (disposed) return;
      loading = await (takePreparedPdf(doc) ?? loadReaderPdf(doc.id, abort.signal));
      if (disposed) { void loading.destroy(); return; }
      const loaded = await loading.promise;
      const first = await loaded.getPage(1);
      if (disposed) return;
      const viewport = first.getViewport({ scale: 1 });
      const minimum = minimumPdfZoom(container.current?.clientWidth ?? 0, viewport.width);
      setMinimumZoom(minimum);
      setZoom(value => Math.max(value, minimum));
      setBase({ width: viewport.width, height: viewport.height });
      resetPages(first, loaded.numPages, 0);
      setPdf(loaded);
      if (doc.pageCount === null) {
        // Page count is optional metadata. Keep the loaded document readable.
        void setDocumentPageCount({ id: doc.id, pageCount: loaded.numPages })
          .then(() => client.invalidateQueries({ queryKey: documentsKey }))
          .catch(() => { if (!disposed) toast.error("Could not save the PDF page count."); });
      }
    })().catch(error => { if (!disposed) setError(error instanceof Error ? error.message : String(error)); });
    return () => { disposed = true; abort.abort(); void loading?.destroy(); };
    // Not keyed on pageCount: saving it must not reload the document.
  }, [doc.id, doc.available, client]);

  const sizes = useMemo(() => pages.map(page => {
    if (!page) return { width: base.width * zoom, height: base.height * zoom };
    const viewport = page.getViewport({ scale: zoom });
    return { width: viewport.width, height: viewport.height };
  }), [pages, zoom, base]);
  // All pages share one scroll range. Size it to the widest page plus
  // writing space on both sides, expanding for marks beyond that space.
  const sheetStyle = useMemo(() => {
    if (IS_IOS && !IS_IPAD) return {};
    const widest = sizes.reduce((max, size) => Math.max(max, size.width), 0);
    // Grow only the side containing a mark so a right-side box never
    // pushes the paper (and the box itself) farther to the right.
    let left = widest / 2 + writingMargin(widest);
    let right = left;
    for (const mark of annotations.marks) {
      const width = sizes[mark.page - 1]?.width;
      if (!width) continue;
      if (mark.kind === "text") {
        const x = (mark.x - 0.5) * width;
        left = Math.max(left, -x);
        right = Math.max(right, x + pdfTextBoxWidth(zoom, canvasTool === "text", mark.width === undefined ? undefined : mark.width * width));
      } else {
        for (const point of mark.points) {
          left = Math.max(left, (0.5 - point.x + mark.width / 2) * width);
          right = Math.max(right, (point.x - 0.5 + mark.width / 2) * width);
        }
      }
    }
    return { paddingLeft: left - widest / 2, paddingRight: right - widest / 2 };
  }, [annotations.marks, sizes, zoom, canvasTool]);
  const heights = useMemo(() => sizes.map(size => size.height + PAGE_GAP), [sizes]);
  const latestHeights = useRef(heights);
  latestHeights.current = heights;

  const lastWidth = useRef(0);
  // Reads the scroll position at most once a frame, and only sets state when
  // the render window or the page number actually changes.
  const measure = useCallback(() => {
    const element = container.current;
    if (!element || pinchActive.current) return;
    const rows = latestHeights.current;
    if (!rows.length) return;
    const next = visiblePages(rows, element.scrollTop, element.clientHeight);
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
  }, []);
  const saveView = useCallback(() => {
    const viewport = container.current;
    if (!viewport || !restored.current) return;
    const page = shownPage.current;
    const top = latestHeights.current.slice(0, page - 1).reduce((sum, height) => sum + height, 0);
    const height = latestHeights.current[page - 1] - PAGE_GAP;
    // Older iPad views stored scrollLeft with 600 points of padding on each side.
    const horizontal = viewport.scrollLeft + (IS_IOS && !IS_IPAD ? 0 : PDF_CANVAS_MARGIN * zoomValue.current)
      - (IS_IPAD ? (content.current?.firstElementChild as HTMLElement | null)?.offsetLeft ?? 0 : 0);
    const kept = fitting.current && zoomValue.current !== saved.zoom;
    writePdfView(doc.id, {
      page, ...(kept ? { zoom: saved.zoom, horizontal: saved.horizontal, width: saved.width }
        : { zoom: zoomValue.current, horizontal, width: fitting.current ? saved.width : viewport.clientWidth }),
      ...((!IS_IOS || IS_IPAD) && height > 0 ? { vertical: Math.min(1, Math.max(0, (viewport.scrollTop - top) / height)) } : {}),
    });
  }, [doc.id]);
  const zoomFor = (width: number) => width >= (saved.width ?? 0) - 1 ? saved.zoom
    : Math.min(saved.zoom, clampZoom(width / base.width, zoomFloor.current));
  function scheduleMeasure() {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => { frame.current = 0; measure(); saveView(); });
  }
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function jump(page: number, vertical = 0) {
    const element = container.current;
    if (!element) return;
    const top = latestHeights.current.slice(0, page - 1).reduce((sum, value) => sum + value, 0);
    element.scrollTop = top + vertical * (latestHeights.current[page - 1] - PAGE_GAP);
    // Keep the requested page active even when it can't align to the top.
    pageJump.current = { page, scrollTop: element.scrollTop, vertical };
    measure();
  }
  function jumpToReference(page: number) {
    if (page > pages.length) {
      toast(`Page ${page} is unavailable in this PDF.`, { duration: 6000 });
      jump(1);
    } else jump(page);
  }
  // iPhone and iPad keep the system selection handles and menu.
  const glide = usePdfGlide({ pdf, root, viewport: container, enabled: !IS_IOS,
    ignores: () => canvasTool !== "read" || selecting || cropping || pinching });
  const [speech, setSpeech] = useState<Passage | null>(null);
  const find = usePdfFind(pdf, root, fullscreen, jump);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    if (pages.length && !restored.current && element.clientWidth) {
      if (!saved.hasZoom || fitOnOpen) {
        const fit = clampZoom(element.clientWidth / base.width, minimumZoom);
        if (zoom !== fit) { setZoom(fit); return; }
      } else if (!IS_IOS && saved.width && element.clientWidth < saved.width - 1 && base.width * saved.zoom > element.clientWidth + 1) {
        fitting.current = true;
        const fit = zoomFor(element.clientWidth);
        if (zoom !== fit) { setZoom(fit); return; }
      }
      restored.current = true;
      if (container.current && (!IS_IOS || IS_IPAD)) {
        const margin = PDF_CANVAS_MARGIN * zoom;
        const paperLeft = (content.current?.firstElementChild as HTMLElement | null)?.offsetLeft ?? 0;
        element.scrollLeft = IS_IPAD
          ? paperLeft + (saved.horizontal ?? margin) - margin
          : !saved.hasZoom || fitOnOpen || fitting.current ? writingMargin(base.width * zoom)
          // Saved in a pane of another width: the same spot stays in the middle.
          : (saved.horizontal ?? margin) - margin + (saved.width ? (saved.width - element.clientWidth) / 2 : 0);
      }
      if (initialPage !== undefined) jumpToReference(initialPage);
      else jump(Math.min(saved.page, pages.length), !IS_IOS || IS_IPAD ? saved.vertical ?? 0 : 0);
    }
    measure();
    const observer = new ResizeObserver(() => {
      if (!restored.current && pages.length && element.clientWidth) {
        // A preloaded, hidden pane can first become measurable after mounting.
        setVisibleWidth(element.clientWidth);
        return;
      }
      // On the full page, a file that filled the width keeps filling it when the
      // side panel opens or closes. A zoom of the user's own stays.
      const wasFit = fullscreen && !IS_IOS && !!lastWidth.current && element.clientWidth !== lastWidth.current &&
        Math.abs(zoomValue.current - clampZoom(lastWidth.current / base.width, zoomFloor.current)) < .005;
      if ((followPane.current || wasFit || fitting.current) && pages.length && element.clientWidth && !pinchActive.current) {
        const fit = fitting.current ? zoomFor(element.clientWidth) : clampZoom(element.clientWidth / base.width, zoomFloor.current);
        if (fit !== zoomValue.current) {
          // A refit to the panel keeps the line being read at the top in place.
          const anchor = anchorAt(undefined, wasFit || fitting.current ? element.getBoundingClientRect().top + 24 : undefined);
          zoomAnchor.current = anchor && { ...anchor, x: .5 };
          lastWidth.current = element.clientWidth;
          setZoom(fit);
          return;
        }
      }
      if ((!IS_IOS || IS_IPAD) && pages.length) {
        const minimum = minimumPdfZoom(element.clientWidth, base.width);
        if (minimum !== zoomFloor.current) {
          setMinimumZoom(minimum);
          if (zoomValue.current < minimum) {
            zoomAnchor.current = anchorAt();
            setZoom(minimum);
          }
        }
      }
      // A zoomed page stays centred on the same spot when its pane resizes.
      if (!IS_IOS && lastWidth.current && element.clientWidth) element.scrollLeft += (lastWidth.current - element.clientWidth) / 2;
      lastWidth.current = element.clientWidth;
      scheduleMeasure();
    });
    observer.observe(element);
    return () => observer.disconnect();
    // Re-measure when the layout changes size, not on every page arrival.
  }, [pages.length, zoom, base.width, visibleWidth]);
  useLayoutEffect(() => {
    // Lazy page loads can replace estimated sizes above the destination.
    // Realign the jump while the reader is still at its last scroll position.
    const target = pageJump.current;
    const element = container.current;
    if (!target || !element) return;
    const top = Math.min(target.scrollTop, element.scrollHeight - element.clientHeight);
    if (Math.abs(top - element.scrollTop) < 1) jump(target.page, target.vertical);
  }, [heights]);
  useEffect(() => {
    if (!pdf || !restored.current || current !== shownPage.current) return;
    saveView();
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
    for (const { element } of previewPages.current) { element.style.transform = ""; element.style.transformOrigin = ""; element.style.willChange = ""; }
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
    const value = clampZoom(next, zoomFloor.current);
    if (value === zoomValue.current) return;
    followPane.current = fitting.current = false;
    clearPreview();
    zoomAnchor.current = anchorAt();
    setZoom(value);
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
      preview = Math.max(preview, zoomFloor.current);
      if (preview !== zoomValue.current) {
        followPane.current = fitting.current = false;
        zoomAnchor.current = anchor;
        setZoom(preview);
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
        const origin = anchor;
        previewPages.current = Array.from(grid.querySelectorAll<HTMLElement>("[data-pdf-page]:has(canvas)"), page => {
          const bounds = page.getBoundingClientRect();
          page.style.transformOrigin = `${origin.clientX - bounds.left}px ${origin.clientY - bounds.top}px`;
          page.style.willChange = "transform";
          return { element: page, gapOffset: (Number(page.dataset.pdfPage) - 1 - origin.page) * PAGE_GAP };
        });
        grid.style.pointerEvents = "none";
        // Transforms can otherwise grow the scrollable overflow and introduce
        // a scrollbar (and a narrower viewport) before the zoom commits.
        if (!touch) grid.style.overflow = "clip";
      }
      preview = clampZoom(value, zoomFloor.current);
      if (!previewFrame) previewFrame = requestAnimationFrame(() => {
        previewFrame = 0;
        const scale = preview / zoomValue.current;
        // Scale page content around the gesture anchor while keeping each gap in CSS pixels.
        for (const { element, gapOffset } of previewPages.current) {
          if (IS_IPAD && gapOffset === 0) {
            const canvas = element.querySelector("canvas");
            if (canvas) pinchRenderers.get(canvas)?.(preview);
          }
          element.style.transform = `translate3d(${panX}px, ${panY + gapOffset * (1 - scale)}px, 0) scale(${scale})`;
        }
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
      const from = anchor ? preview : zoomValue.current;
      // A mouse notch is one large delta: cap each event at 10 percentage points.
      show(Math.max(from - .1, Math.min(from + .1, from * Math.exp(-delta * 0.01))), event);
    }
    function gesture(event: Event) {
      event.preventDefault();
      if (ipadDrawing.current && element?.querySelector("[data-pdf-pencil-active]")) return;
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
    const pencilTouch = (event: TouchEvent) => IS_IPAD && Array.from(event.changedTouches).some(contact => "touchType" in contact && contact.touchType === "stylus");
    const drawingTouch = (event: TouchEvent) => {
      if (!ipadDrawing.current) return false;
      if (pencilTouch(event) || element.querySelector("[data-pdf-pencil-active]")) { event.preventDefault(); return true; }
      return false;
    };
    const beginTouch = (event: TouchEvent) => {
      if (drawingTouch(event)) return;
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
      if (drawingTouch(event)) return;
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
  }, [doc.available, error]);
  const textMenu = useRef<HTMLDivElement>(null);
  const scrollingContent = useRef<HTMLDivElement>(null);
  type TextAnchor = { left: number; top: number; bottom: number };
  const [textAction, setTextAction] = useState<TextAnchor | null>(null);
  useEffect(() => {
    if (!textAction && annotationEditor?.kind !== "area") setShowHighlightColors(false);
  }, [textAction, annotationEditor?.kind]);
  useLayoutEffect(() => {
    const menu = textMenu.current;
    const viewport = container.current, host = scrollingContent.current;
    if (!menu || !viewport || !host || !textAction) return;
    // Position against the visible pane, then let the menu scroll with the text.
    const position = () => {
      const pane = viewport.getBoundingClientRect(), content = host.getBoundingClientRect();
      const left = pane.left - content.left + 8, top = pane.top - content.top + 8;
      menu.style.maxWidth = `${Math.max(0, viewport.clientWidth - 16)}px`;
      menu.style.maxHeight = `${Math.max(0, viewport.clientHeight - 16)}px`;
      const above = textAction.top - menu.offsetHeight - 6;
      const below = textAction.bottom + 6;
      menu.style.left = `${Math.max(left, Math.min(textAction.left, left + viewport.clientWidth - menu.offsetWidth - 16))}px`;
      menu.style.top = `${Math.max(top, Math.min(above >= top ? above : below, top + viewport.clientHeight - menu.offsetHeight - 16))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [textAction]);
  useEffect(() => {
    const reader = content.current;
    const viewport = container.current;
    const host = scrollingContent.current;
    if (!reader || !viewport || !host) return;
    let frame = 0;
    let dragging = false;
    let dragPosition: TextAnchor | null = null;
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
      glide?.clear();
      const selection = window.getSelection();
      if (selection?.anchorNode && reader.contains(selection.anchorNode)) selection.removeAllRanges();
    };
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // The menu holds still during a drag, so skip rebuilding the quote each frame.
        if (dragging && dragPosition && glide?.getSelection()) return;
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
          top: selected.anchor.top - bounds.top, bottom: selected.anchor.bottom - bounds.top };
        if (dragging) dragPosition ??= live;
        const position = dragPosition ?? live;
        setTextAction(previous => previous?.left === position.left && previous.top === position.top && previous.bottom === position.bottom ? previous : position);
      });
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
    document.addEventListener("selectionchange", update);
    const viewer = root.current;
    viewer?.addEventListener(PDF_SELECTION_EVENT, update);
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
      viewer?.removeEventListener(PDF_SELECTION_EVENT, update);
      window.removeEventListener("keydown", key);
      reader.removeEventListener("pointerdown", startDrag);
      window.removeEventListener("pointerup", endDrag, true);
      window.removeEventListener("pointercancel", endDrag, true);
      window.removeEventListener("blur", endDrag);
      viewport.removeEventListener("pointercancel", clear);
    };
  }, [doc.id, doc.name, doc.available, selecting, cropping, pinching, pending?.id, zoom, error, nativeSelectionMenu, pendingPdfQuote, glide]);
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
    if (selecting || cropping || pinching || pending || writeBlocked || !annotations.ready || !content.current) return;
    const selected = readPdfTextSelection(content.current, doc) ?? (nativeSelectionMenu ? savedTextSelection.current : null);
    if (!selected) return;
    const draft = { anchors: selected.anchors, excerpt: selected.parts.map(part => part.text).join("\n") };
    try {
      if (kind === "highlight") { annotations.create({ kind, ...draft, color }); setAnnotationEditor(null); }
      else setAnnotationEditor({ kind: "new", anchorPage: selected.anchors[0].page, ...draft, ...annotationPosition(selected.anchor) });
      savedTextSelection.current = null;
      glide?.clear(); window.getSelection()?.removeAllRanges(); setTextAction(null); setShowHighlightColors(false);
    } catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); }
  };
  const highlightArea = (color = highlightColor) => {
    if (annotationEditor?.kind !== "area" || !annotations.ready || writeBlocked) return;
    try { annotations.create({ kind: "highlight", anchors: annotationEditor.anchors, color }); setAnnotationEditor(null); setShowHighlightColors(false); }
    catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); }
  };
  const quoteText = async () => {
    if (!quoteModuleId || selecting || cropping || pinching || pendingPdfQuote.state || !content.current) return;
    // Formulas are read while the text is being selected, so this rarely waits.
    const maths = pdfMathPending(content.current);
    if (maths) await maths;
    if (!content.current || pendingPdfQuote.state) return;
    const selected = readPdfTextSelection(content.current, doc) ?? (nativeSelectionMenu ? savedTextSelection.current : null);
    if (!selected) { setTextAction(null); return; }
    pendingPdfQuote.setState(previous => previous ?? ({ id: crypto.randomUUID(), kind: "text", moduleId: quoteModuleId, status: "draft", parts: selected.parts }));
    savedTextSelection.current = null;
    if (nativeSelectionMenu) window.getSelection()?.removeAllRanges();
    setTextAction(null);
  };
  // Keep handlers fresh without unregistering on every selection update.
  const selectionActions = useRef({ quoteText, annotateText, chooseHighlightColor });
  selectionActions.current = { quoteText, annotateText, chooseHighlightColor };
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
      const state = { active, canQuote: active && !!moduleId, canHighlight: writable, canComment: writable, lastColor: highlightColor === "primary" ? "purple" : highlightColor };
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
  }, [nativeSelectionMenu, doc.id, doc.name, moduleId, selecting, cropping, pinching, pending?.id, annotationEditor, annotations.ready, writeBlocked, highlightColor, pendingPdfQuote]);
  const pageRequest = useSelector(pdfPageRequest, state => state);
  useEffect(() => {
    if (pageRequest?.id !== doc.id || !pages.length) return;
    if (pageRequest.paneModuleId !== undefined) {
      if (pageRequest.paneModuleId !== paneModuleId) return;
      jumpToReference(pageRequest.page);
    } else jump(Math.max(1, Math.min(pages.length, pageRequest.page)));
    pdfPageRequest.setState(() => null);
  }, [pageRequest, doc.id, pages.length, paneModuleId]);
  const toggleSelection = useCallback(() => {
    if (cropBusy.current || pendingPdfQuote.state || !pdf) return;
    setCanvasTool("read");
    setAnnotationEditor(null); setQuoteError(""); setQuestionCropping(false); setAnnotationArea(false); setSelecting(value => questionCropping || annotationArea || !value);
  }, [pdf, questionCropping, annotationArea, pendingPdfQuote]);
  const toggleQuestionCrop = useCallback(() => {
    if (!bankEnabled || writeBlocked || cropBusy.current || pendingPdfQuote.state || !pdf || questionDraft) return;
    setCanvasTool("read");
    setAnnotationEditor(null); setQuestionCropping(!questionCropping); setAnnotationArea(false); setSelecting(!questionCropping);
  }, [bankEnabled, writeBlocked, pdf, questionDraft, questionCropping, pendingPdfQuote]);
  const toggleAnnotate = useCallback(() => {
    setCanvasTool("read");
    setQuestionCropping(false); setAnnotationEditor(null); setAnnotationArea(value => !value); setSelecting(!annotationArea);
  }, [annotationArea]);
  const saveViewBeforeMove = useCallback(() => {
    // Commit the preview first so the anchor and scroll offsets use the same zoom.
    if (pinchActive.current) flushSync(() => { finishPinch.current?.(); });
    measure();
    saveView();
  }, [measure, saveView]);
  const onMoveError = useCallback((error: unknown) => setQuoteError(String(error)), []);
  const { destinations, showOpenBeside, besideQuestions, worksheetId } = useDocumentDestinations({
    doc, root, fullscreen, filesPreview, notePane, paneModuleId, originPane, nativeTools, worksheetReference,
    saveViewBeforeMove, onError: onMoveError, questionsEnabled,
  });
  const openQuoteNote = useCallback(() => {
    if (!moduleId) return;
    if (nativeTools && filesPreview) { postNativeEvent("openModule", { moduleId }); return; }
    setModulePage(moduleId, "notes");
    void navigate({ to: "/$moduleId", params: { moduleId } }).catch(error => setQuoteError(String(error)));
  }, [moduleId, navigate, nativeTools, filesPreview]);
  useEffect(() => {
    if (!moduleId || worksheetReference || !pdf || pending || cropping) return;
    return registerCommand({ ...action("pdf.select-region"), keywords: ["pdf", "quote"], run: toggleSelection });
  }, [moduleId, worksheetReference, pdf, pending, cropping, toggleSelection]);
  const toolbarScope = () => fullscreen ? document.getElementById("pdf-toolbar") : null;
  const ownsPdfFocus = (target: EventTarget | null): target is Element =>
    target instanceof Element && !target.closest(`${pdfShortcutFields}, ${pdfShortcutOverlays}, [role="search"]`) &&
    !!(root.current?.contains(target) || toolbarScope()?.contains(target));
  const chooseCanvasTool = (tool: PdfCanvasTool) => {
    if (tool === "read") {
      cancelSelection();
      setAnnotationEditor(null);
    }
    setCanvasTool(tool);
    container.current?.focus({ preventScroll: true });
  };
  const canUseCanvasTool = (tool: PdfCanvasTool) => !!pdf && !IS_IOS && !cropping && !pinching &&
    (tool === "read" || !selecting && (tool === "pan" || annotations.ready && !writeBlocked));
  const stepPage = (step: number) => {
    const page = shownPage.current + step;
    if (page >= 1 && page <= pages.length) jump(page);
  };
  const zoomBy = (delta: number) => changeZoom((finishPinch.current?.() ?? zoomValue.current) + delta);
  const focusPageInput = () => { pageInput.current?.focus(); pageInput.current?.select(); };
  const canHighlight = annotations.ready && !writeBlocked;
  const canUseTextSelection = !!textAction && !annotationEditor && !selecting && !cropping && !pinching && !pending;
  const canQuoteText = !!moduleId && !worksheetReference;
  const runHighlight = () => annotationEditor?.kind === "area" ? highlightArea() : annotateText("highlight");
  const canUseHistory = !IS_IOS && canHighlight;
  const nativeHistory = useRef({ ownsPdfFocus, canUseHistory, history });
  nativeHistory.current = { ownsPdfFocus, canUseHistory, history };
  useLayoutEffect(() => {
    if (IS_IOS || !capabilities.nativeHistory) return;
    let disposed = false;
    const ownsFocus = (target: EventTarget | null) => nativeHistory.current.ownsPdfFocus(target);
    // A sibling note also updates the shared native Edit menu on focus changes.
    // Claim it after those listeners, and release it before the next focusin.
    const claim = () => queueMicrotask(() => {
      if (!disposed && ownsFocus(document.activeElement)) setNativeEditorHistory(true);
    });
    const release = (event: FocusEvent) => {
      if (ownsFocus(event.target) && !ownsFocus(event.relatedTarget)) setNativeEditorHistory(false);
    };
    const unlisten = listen<string>("menu", ({ payload }) => {
      const current = nativeHistory.current;
      if (disposed || !current.ownsPdfFocus(document.activeElement) || !current.canUseHistory || pdfShortcutOverlayOpen()) return;
      if (payload === "editor-undo") current.history(true);
      if (payload === "editor-redo") current.history(false);
    });
    void unlisten.catch(console.error);
    document.addEventListener("focusin", claim);
    document.addEventListener("focusout", release, true);
    claim();
    return () => {
      disposed = true;
      if (ownsFocus(document.activeElement)) setNativeEditorHistory(false);
      document.removeEventListener("focusin", claim);
      document.removeEventListener("focusout", release, true);
      void unlisten.then(stop => stop()).catch(console.error);
    };
  }, []);

  useEffect(() => {
    const commands = [
      ...pdfTools.filter(canUseCanvasTool).map(tool => ({ ...action(pdfToolActions[tool]), run: () => chooseCanvasTool(tool) })),
      ...(pages.length ? [
        { ...action("pdf.page.previous"), run: () => stepPage(-1) },
        { ...action("pdf.page.next"), run: () => stepPage(1) },
        { ...action("pdf.zoom-in"), run: () => zoomBy(0.1) },
        { ...action("pdf.zoom-out"), run: () => zoomBy(-0.1) },
        ...(!nativeTools ? [{ ...action("pdf.go-to-page"), run: focusPageInput }] : []),
      ] : []),
      ...(canUseTextSelection && canQuoteText ? [{ ...action("pdf.quote.text"), run: quoteText }] : []),
      ...(canUseTextSelection && canHighlight ? [{ ...action("pdf.comment.text"), run: () => annotateText("comment") }] : []),
      ...(canHighlight && (canUseTextSelection || annotationEditor?.kind === "area") ? [{
        ...action("text.highlight"), id: "pdf.highlight",
        title: annotationEditor?.kind === "area" ? "Highlight area" : "Highlight selected PDF text",
        shortcut: pdfShortcutHint("text.highlight"), run: runHighlight,
      }] : []),
      ...(canUseHistory ? [
        ...(undo.current.length ? [{ id: "pdf.undo", title: "Undo PDF drawing edit", shortcut: pdfShortcutHint("history.undo"), run: () => history(true) }] : []),
        ...(redo.current.length ? [{ id: "pdf.redo", title: "Redo PDF drawing edit", shortcut: pdfShortcutHint("history.redo"), run: () => history(false) }] : []),
      ] : []),
    ];
    const unregister = commands.map(command => registerCommand({ ...command, keywords: ["pdf", "reader"] }));
    return () => unregister.forEach(remove => remove());
  });

  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const scopes = [root.current, root.current?.closest("[data-pdf-note]") ?? null, toolbarScope()];
      if (!acceptsPdfShortcut(event, scopes) || event.keyCode === 229) return;
      const matches = (id: string) => matchesShortcut(event, action(id).keys);
      const local = ownsPdfFocus(event.target) && ownsPdfFocus(document.activeElement);
      const selected = () => !annotationEditor && !selecting && !cropping && !pinching && !pending &&
        content.current && readPdfTextSelection(content.current, doc);
      const tool = local ? pdfTools.find(tool => matches(pdfToolActions[tool]) && canUseCanvasTool(tool)) : undefined;
      let run: (() => void) | undefined;
      if (tool) run = () => chooseCanvasTool(tool);
      else if (local && pages.length && (matches("pdf.page.previous") || matchesShortcut(event, "ArrowLeft"))) run = () => stepPage(-1);
      else if (local && pages.length && (matches("pdf.page.next") || matchesShortcut(event, "ArrowRight"))) run = () => stepPage(1);
      else if (local && matches("pdf.quote.text") && canQuoteText && selected()) run = quoteText;
      else if (local && matches("pdf.comment.text") && canHighlight && selected()) run = () => annotateText("comment");
      else if (local && matches("text.highlight") && canHighlight && (annotationEditor?.kind === "area" || selected())) run = runHighlight;
      else if (local && matches("history.undo") && canUseHistory) run = () => history(true);
      else if (local && matches("history.redo") && canUseHistory) run = () => history(false);
      else if (local && pages.length && matches("pdf.zoom-in")) run = () => zoomBy(0.1);
      else if (local && pages.length && matches("pdf.zoom-out")) run = () => zoomBy(-0.1);
      else if (matches("pdf.go-to-page") && pages.length && pageInput.current) run = focusPageInput;
      else if (matches("pdf.crop-question") && bankEnabled && pdf && !pending && !cropping && !questionDraft && !writeBlocked) run = toggleQuestionCrop;
      else if (matches("pdf.annotate-area") && pdf && !pending && !cropping && canHighlight) run = toggleAnnotate;
      else if (matches("pdf.select-region") && moduleId && !worksheetReference && pdf && !pending && !cropping) run = toggleSelection;
      else if (matches("pdf.quote.insert") && quoteInNote && pending?.moduleId === moduleId && pending.status === "draft") run = openQuoteNote;
      if (!run || pdfShortcutOverlayOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  });
  useEffect(() => {
    if (!quoteInNote || pending?.moduleId !== doc.moduleId || pending.status !== "draft") return;
    return registerCommand({ id: "pdf.quote.open-note", title: "Open note", shortcut: pdfShortcutHint("pdf.quote.insert"), keywords: ["pdf", "quote", "insert", "cursor"], run: openQuoteNote });
  }, [quoteInNote, pending?.moduleId, pending?.status, doc.moduleId, openQuoteNote]);
  const activeSet = useMemo(() => new Set(active), [active]);
  const canvasOptions = useMemo(() => ({
    tool: selecting || pinching ? "read" as const : canvasTool,
    color: inkColor, inkWidth, marks: annotations.marks, actions: canvasActions, disabled: !annotations.ready || writeBlocked,
  }), [selecting, pinching, canvasTool, inkColor, inkWidth, annotations.marks, canvasActions, annotations.ready, writeBlocked]);

  // The backdrop matches the app header, so the page sits on one surface.
  const nativeActions = useRef<PdfReaderActions | null>(null);
  nativeActions.current = {
    zoomIn: () => changeZoom((finishPinch.current?.() ?? zoom) + 0.1),
    zoomOut: () => changeZoom((finishPinch.current?.() ?? zoom) - 0.1),
    toggleSelect: toggleSelection,
    toggleAnnotate,
    setDrawingTool: tool => {
      if (!IS_IPAD || !annotations.ready || writeBlocked || !pdf || pending || cropping) return;
      setSelecting(false); setAnnotationArea(false); setQuestionCropping(false); setAnnotationEditor(null); setCanvasTool(tool);
    },
    setDrawingColor: color => { if (IS_IPAD && /^#[0-9a-f]{6}$/i.test(color)) setInkColor(color); },
    setDrawingWidth: halfPoints => {
      if (IS_IPAD && Number.isInteger(halfPoints) && halfPoints >= 2 && halfPoints <= 20) setInkWidth(halfPoints / 2);
    },
    undo: () => { if (IS_IPAD && annotations.ready && !writeBlocked) history(true); }, redo: () => { if (IS_IPAD && annotations.ready && !writeBlocked) history(false); },
    toggleQuestionCrop,
    toggleFind: find.toggle,
    goToPage: page => { if (pages.length) jump(Math.max(1, Math.min(pages.length, Math.round(page)))); },
    openBeside: () => destinations.beside?.(),
  };
  const pageCount = pages.length || doc.pageCount || 0;
  const canSelect = !pending && !cropping && !!pdf;
  const nativeState = nativeTools ? JSON.stringify({
    page: current, pageCount, zoom: Math.round(zoom * 100),
    selecting: selecting && !annotationArea && !questionCropping, annotating: annotationArea,
    questionCropping, canCropQuestion: bankEnabled && canSelect && !questionDraft && !writeBlocked,
    drawingTool: canvasTool, drawingColor: inkColor, drawingWidthHalfPoints: inkWidth * 2, canDraw: IS_IPAD && canSelect && annotations.ready && !writeBlocked,
    canUndo: !!undo.current.length && !writeBlocked, canRedo: !!redo.current.length && !writeBlocked,
    canSelect: !!moduleId && canSelect, canAnnotate: canSelect && annotations.ready && !writeBlocked, canZoomIn: zoom < 3, canZoomOut: zoom > minimumZoom,
  }) : null;
  useEffect(() => {
    if (!nativeState) return;
    const actions: PdfReaderActions = {
      zoomIn: () => nativeActions.current?.zoomIn(), zoomOut: () => nativeActions.current?.zoomOut(),
      toggleSelect: () => nativeActions.current?.toggleSelect(), toggleAnnotate: () => nativeActions.current?.toggleAnnotate(),
      setDrawingTool: tool => nativeActions.current?.setDrawingTool(tool), setDrawingColor: color => nativeActions.current?.setDrawingColor(color),
      setDrawingWidth: width => nativeActions.current?.setDrawingWidth(width),
      undo: () => nativeActions.current?.undo(), redo: () => nativeActions.current?.redo(),
      toggleQuestionCrop: () => nativeActions.current?.toggleQuestionCrop(),
      toggleFind: () => nativeActions.current?.toggleFind?.(),
      goToPage: page => nativeActions.current?.goToPage(page), openBeside: () => nativeActions.current?.openBeside(),
    };
    return pdfReaderControls.set({ documentId: doc.id, state: JSON.parse(nativeState), actions });
  }, [nativeState, doc.id]);
  return <div ref={root} data-document-destinations data-pdf-location={JSON.stringify({ id: doc.id, page: current, fullscreen })} data-pdf-ios={IS_IOS || undefined} data-pdf-ipad={IS_IPAD || undefined} tabIndex={-1} onKeyDown={event => {
    if (event.key === "Escape" && annotationEditor?.kind === "area") setAnnotationEditor(null);
  }} className="pdf-viewer @container/pdf relative flex h-full min-h-0 min-w-0 flex-col bg-background">
    {annotationEditor?.kind === "area" && <div ref={annotationMenu} role="group" aria-label="PDF area actions" className={`${surfaceClass} pdf-floating-menu absolute z-30 w-max max-w-[calc(100%-1rem)] overflow-y-auto p-1`} style={{ left: annotationEditor.left, top: annotationEditor.top, maxHeight: `calc(100% - ${annotationEditor.top + 8}px)` }}>
      <div className="flex flex-wrap items-center justify-center gap-0.5">
        <IconTooltip label="Highlight area" hint={pdfShortcutHint("text.highlight")}><button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-label="Highlight area" disabled={!annotations.ready || writeBlocked} onClick={() => highlightArea()}><Highlighter className="@max-[23rem]/pdf:hidden" aria-hidden="true" />Highlight</button></IconTooltip>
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
    {(!annotations.ready || showAnnotationSaving || annotations.error) && <div className="absolute bottom-3 right-3 z-30 max-w-64 rounded floating-surface p-2 text-xs shadow" role={annotations.error ? "alert" : "status"}>
      {annotations.error || (!annotations.ready ? "Loading annotations…" : "Saving annotations…")}
      {annotations.error && <button type="button" className="ml-2 underline" disabled={writeBlocked} onClick={() => { try { annotations.retry(); } catch (error) { setQuoteError(error instanceof Error ? error.message : String(error)); } }}>Retry annotations</button>}
    </div>}
    {detectingQuestions && bankEnabled && moduleId && pdf && <QuestionDetectDialog pdf={pdf} moduleId={moduleId} documentId={doc.id} onClose={() => setDetectingQuestions(false)} />}
    {moduleId && bankEnabled && questionDraft && <QuestionCropDialog moduleId={moduleId} draft={questionDraft} onClose={() => setQuestionDraft(null)} onSaved={() => { setQuestionCropping(true); setAnnotationArea(false); setSelecting(true); }} />}
    {!nativeTools && <ReaderTools fullscreen={fullscreen} leading={leading} trailing={trailing ??
      (IS_IOS && destinations.fullscreen && <PdfViewDestination fullscreen={destinations.fullscreen} />)}>
      <PdfToolGroup>
        {(!IS_IPAD || pageCount > 1) && <div className="pdf-page-picker flex shrink-0 items-center gap-1 text-xs tabular-nums"><IconTooltip label="Go to page" hint={IS_IOS ? pdfShortcutHint("pdf.go-to-page") : ["pdf.go-to-page", "pdf.page.previous", "pdf.page.next"].map(pdfShortcutHint).join(" / ")}><input ref={pageInput} aria-label="Page number" inputMode={IS_IOS ? "numeric" : undefined} disabled={!pages.length} className="rounded bg-transparent px-1 text-center focus:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" style={{ width: `calc(${Math.max(2, String(pageCount).length)}ch + 0.5rem)` }} value={input} onInput={event => setInput(event.currentTarget.value)} onBlur={() => setInput(String(current))} onKeyDown={event => {
          if (event.key !== "Enter") return;
          const page = parsePage(event.currentTarget.value, pages.length); if (page !== null) jump(page); else setInput(String(current));
        }} /></IconTooltip><span className="whitespace-nowrap text-muted-foreground">/ {pageCount || "?"}</span></div>}
      </PdfToolGroup>
      <span aria-hidden="true" className="pdf-tool-divider hidden" />
      <PdfToolGroup divided>
        <DocumentZoom percent={Math.round(zoom * 100)} canDecrease={!!pdf && zoom > minimumZoom} canIncrease={!!pdf && zoom < 3}
          outHint={formatKeys(action("pdf.zoom-out").keys)} inHint={formatKeys(action("pdf.zoom-in").keys)}
          decrease={() => changeZoom((finishPinch.current?.() ?? zoom) - 0.1)}
          increase={() => changeZoom((finishPinch.current?.() ?? zoom) + 0.1)} />
      </PdfToolGroup>
      <span aria-hidden="true" className="pdf-tool-divider hidden" />
      <PdfToolGroup divided>
        {moduleId && !worksheetReference && <ToolButton hint={formatKeys(action("pdf.select-region").keys)} label="Quote region" pressed={selecting && !annotationArea && !questionCropping} disabled={!!pending || cropping || !pdf} onClick={toggleSelection}><SquareDashedMousePointer /></ToolButton>}
        {bankEnabled && <ToolButton label="Crop question" hint={formatKeys(action("pdf.crop-question").keys)} pressed={questionCropping} disabled={!!pending || cropping || !pdf || !!questionDraft || writeBlocked} onClick={toggleQuestionCrop}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3" />
            <path d="M9.5 9a2.5 2.5 0 0 1 5 .5c0 1.5-2.5 2-2.5 3.5" />
            <path d="M12 16h.01" />
          </svg>
        </ToolButton>}
        <ToolButton label="Annotate area" hint={formatKeys(action("pdf.annotate-area").keys)} pressed={annotationArea} disabled={!!pending || cropping || !pdf || !annotations.ready || writeBlocked} onClick={toggleAnnotate}><Highlighter /></ToolButton>
        {!IS_IOS && <>
          <ToolButton label="Draw on PDF" hint={pdfShortcutHint(pdfToolActions.pen)} pressed={canvasTool === "pen" || canvasTool === "eraser"} disabled={!canUseCanvasTool("pen")} onClick={() => chooseCanvasTool(canvasTool === "pen" || canvasTool === "eraser" ? "read" : "pen")}><Pen /></ToolButton>
          <ToolButton label="Text box" hint={pdfShortcutHint(pdfToolActions.text)} pressed={canvasTool === "text"} disabled={!canUseCanvasTool("text")} onClick={() => chooseCanvasTool(canvasTool === "text" ? "read" : "text")}><Type /></ToolButton>
          <ToolButton label="Pan PDF" hint={pdfShortcutHint(pdfToolActions.pan)} pressed={canvasTool === "pan"} disabled={!canUseCanvasTool("pan")} onClick={() => chooseCanvasTool(canvasTool === "pan" ? "read" : "pan")}><Hand /></ToolButton>
        </>}
        {import.meta.env.DEV && IS_MAC && isTauri() && pdf && <ReadAloud key={doc.id} pdf={pdf} page={current}
          content={content} canSeek={canvasTool === "read" && !selecting && !cropping && !pinching}
          selection={() => content.current ? readPdfTextSelection(content.current, doc)?.parts : undefined}
          highlight={part => {
            if (part && shownPage.current !== part.page) jump(part.page);
            setSpeech(part);
          }} />}
        {find.button}
      </PdfToolGroup>
      {!IS_IOS ? <PdfToolGroup divided><PdfViewDestination split besideWorksheet={!!worksheetId} besideQuestions={besideQuestions} {...destinations} /></PdfToolGroup>
        : showOpenBeside && <PdfViewDestination beside={destinations.beside ?? false} />}
    </ReaderTools>}
    {nativeTools && <div className="native-pdf-find-launcher flex justify-end">{find.button}</div>}
    {find.bar}
    {!IS_IOS && (canvasTool === "pen" || canvasTool === "eraser" || canvasTool === "text") && <div className="relative h-0 shrink-0">
      <div role="group" aria-label="PDF drawing tools" className="absolute right-2 top-2 z-30 flex max-w-[calc(100%-1rem)] items-center gap-1 overflow-x-auto rounded-lg floating-surface p-1 shadow-md">
        {canvasTool !== "text" && <><ToolButton label="Pen" hint={pdfShortcutHint(pdfToolActions.pen)} pressed={canvasTool === "pen"} onClick={() => chooseCanvasTool("pen")}><Pen /></ToolButton>
        <ToolButton label="Eraser" hint={pdfShortcutHint(pdfToolActions.eraser)} pressed={canvasTool === "eraser"} onClick={() => chooseCanvasTool("eraser")}><Eraser /></ToolButton>
        <Popover.Root>
          <Popover.Trigger render={<Button variant="ghost" size="icon-sm" />} aria-label="Colour and thickness" title="Colour and thickness">
            <InkDot color={inkColor} diameter={Math.max(7, inkWidth * 1.5)} />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
              <Popover.Popup className={`${surfaceClass} max-h-(--available-height) max-w-(--available-width) space-y-2 overflow-auto p-3 outline-none`}>
                <InkChoices color={inkColor} width={inkWidth} min={1} max={10}
                  onColor={color => { setInkColor(color); setCanvasTool("pen"); }}
                  onWidth={width => { setInkWidth(width); setCanvasTool("pen"); }} />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root></>}
        <ToolButton label="Undo" hint={formatKeys(action("history.undo").keys)} disabled={!undo.current.length || writeBlocked} onClick={() => history(true)}><Undo2 /></ToolButton>
        <ToolButton label="Redo" hint={formatKeys(action("history.redo").keys)} disabled={!redo.current.length || writeBlocked} onClick={() => history(false)}><Redo2 /></ToolButton>
      </div>
    </div>}
    {(selecting || cropping || quoteError || (quoteInNote && pending?.moduleId === moduleId)) && <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex max-h-[calc(100%-1.5rem)] justify-center">
      <div className="pdf-hint pointer-events-auto flex min-w-0 max-w-sm flex-wrap items-center gap-2 overflow-y-auto rounded-lg floating-surface p-2 text-xs shadow-md [overflow-wrap:anywhere]" role="status">
        {selecting && !pending && <><span className="min-w-0 flex-1">{questionCropping ? "Drag around the question or part" : annotationArea ? "Drag to highlight or comment on an area" : "Drag to select a quote"}</span>{questionCropping && <Button size="xs" variant="secondary" disabled={!pdf || writeBlocked} onClick={() => { cancelSelection(); setDetectingQuestions(true); }}>Detect questions</Button>}<ToolButton size="icon-xs" className="pdf-menu-close" label="Exit selection" hint={!IS_IOS ? pdfShortcutHint(pdfToolActions.read) : undefined} onClick={cancelSelection}><X /></ToolButton></>}
        {cropping && (questionCropping ? "Preparing question crop…" : "Preparing quote…")}{quoteError && <span role="alert">{quoteError}</span>}
        {quoteInNote && pending?.moduleId === moduleId && <>{pending.status === "draft" ? "Quote ready" : pending.status === "saving" ? "Saving quote" : "Quote needs attention"}<IconTooltip label="Open note" hint={formatKeys(action("pdf.quote.insert").keys)}><Button size="xs" aria-keyshortcuts="Meta+Enter Control+Enter" disabled={pending.status !== "draft"} onClick={openQuoteNote}>Open note</Button></IconTooltip>{pending.status === "draft" && <Button size="xs" variant="ghost" onClick={() => pendingPdfQuote.setState(current => current?.id === pending.id && current.status === "draft" ? null : current)}>Discard</Button>}</>}
      </div>
    </div>}
    {!doc.available ? <div className="m-auto grid gap-2 p-6 text-center text-sm text-muted-foreground"><p>Downloading from your other devices</p><p>{(doc.size / 1024 / 1024).toFixed(1)} MB</p></div> : error ? <p role="alert" className="m-auto p-4 text-sm text-destructive">{error}</p> : <div ref={container} tabIndex={0} onPointerDownCapture={event => {
      if (event.pointerType !== "mouse" || event.button !== 0 || !(event.target instanceof Element)) return;
      const control = event.target.closest(`button, a, [tabindex], ${pdfShortcutFields}`);
      if (control && control !== event.currentTarget) return;
      event.currentTarget.focus({ preventScroll: true });
    }} className="pdf-viewport min-h-0 flex-1 overflow-auto overscroll-contain" style={{ overflowAnchor: "none", cursor: canvasTool === "pan" ? "grab" : undefined, touchAction: canvasTool === "pan" ? "none" : undefined }} onPointerDown={canvasTool === "pan" ? event => {
      if (event.button !== 0) return;
      event.preventDefault(); const target = event.currentTarget; target.setPointerCapture(event.pointerId);
      let x = event.clientX; let y = event.clientY;
      const move = (next: PointerEvent) => { target.scrollLeft -= next.clientX - x; target.scrollTop -= next.clientY - y; x = next.clientX; y = next.clientY; };
      const end = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", end); target.removeEventListener("pointercancel", end); };
      target.addEventListener("pointermove", move); target.addEventListener("pointerup", end); target.addEventListener("pointercancel", end);
    } : undefined} onScroll={scheduleMeasure}>
      {!pages.length && <p className="p-8 text-center text-sm text-muted-foreground">Loading PDF</p>}
      <div ref={scrollingContent} className="relative">
        <div ref={content} className={cn("grid min-w-full w-max justify-items-center", (!IS_IOS || IS_IPAD) && "overflow-x-clip")} style={{
          rowGap: PAGE_GAP, paddingBottom: PAGE_GAP,
          ...sheetStyle,
        }}>{sizes.map((size, index) => <PdfPage speech={speech?.page === index + 1 ? speech : undefined} glide={glide} retryPage={failed.has(index) ? retry : undefined} canvasMarks={canvasOptions} find={find} key={index} page={pages[index]} pageNumber={index + 1} width={size.width} height={size.height} zoom={zoom} active={activeSet.has(index)} annotations={annotations.annotations} onAnnotationOpen={openAnnotation} quoteRegions={worksheetReference ? undefined : quoteRegions.get(index + 1)} onQuoteNavigate={navigateToQuote} quoteNavigationDisabled={selecting || cropping || pinching} selecting={selecting && !pending && !cropping && !pinching} onCancel={cancelSelection} onSelect={selectRegion} />)}</div>
        {!nativeSelectionMenu && textAction && !annotationEditor && !pending && !selecting && !cropping && !pinching && <div ref={textMenu} role="group" aria-label="PDF text actions" className={`${surfaceClass} pdf-floating-menu absolute z-30 w-max max-w-[calc(100%-1rem)] overflow-y-auto p-1`}>
          <div className="flex flex-wrap items-center justify-center gap-0.5">
            {canQuoteText && <IconTooltip label="Quote text" hint={pdfShortcutHint("pdf.quote.text")}><button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-label="Quote text" onPointerDown={event => event.preventDefault()} onClick={quoteText}><Quote className="@max-[23rem]/pdf:hidden" aria-hidden="true" />Quote</button></IconTooltip>}
            <IconTooltip label="Highlight" hint={formatKeys(action("text.highlight").keys)}><button type="button" className={cn(menuRowClass, "w-auto shrink-0")} aria-keyshortcuts="Meta+Shift+H Control+Shift+H" disabled={!annotations.ready || writeBlocked} onPointerDown={event => event.preventDefault()} onClick={() => annotateText("highlight")}><Highlighter className="@max-[23rem]/pdf:hidden" aria-hidden="true" />Highlight</button></IconTooltip>
            <ToolButton size="icon-xs" label="Highlight colour" pressed={showHighlightColors} aria-expanded={showHighlightColors} disabled={!annotations.ready || writeBlocked} onPointerDown={event => event.preventDefault()} onClick={() => setShowHighlightColors(value => !value)}>
              <span className="size-2 rounded-full" style={{ backgroundColor: pdfHighlightColors[highlightColor].value }} /><ChevronDown className="size-3" />
            </ToolButton>
            <IconTooltip label="Comment" hint={pdfShortcutHint("pdf.comment.text")}><button type="button" className={cn(menuRowClass, "w-auto shrink-0")} disabled={!annotations.ready || writeBlocked} onPointerDown={event => event.preventDefault()} onClick={() => annotateText("comment")}><MessageSquare className="@max-[23rem]/pdf:hidden" aria-hidden="true" />Comment</button></IconTooltip>
          </div>
          {showHighlightColors && <div className="mt-1 px-1"><PdfHighlightColors color={highlightColor} disabled={!annotations.ready || writeBlocked} onChange={color => { chooseHighlightColor(color); annotateText("highlight", color); }} /></div>}
        </div>}
      </div>
    </div>}
  </div>;
}
