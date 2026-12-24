import { readDocumentZoom, saveDocumentZoom } from "@/lib/document-zoom";
import { documentStyle, readDocumentReferences, withDocumentReferences } from "@/lib/document-style";
import { DocumentOpenState } from "../word-editor/document-open-state";
import { toast } from "sonner";
import { IS_IOS } from "@/lib/platform";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { createPptxEditor, textClipboardParagraphs } from "@pptx-editor.dev/core/editor";
import { createPortal } from "react-dom";
import { installPresentationEngine } from "@/lib/presentation";
import { backgroundPresentationSave } from "@/lib/presentation/background-save";
import { openWordDocument } from "@/lib/word-document-session";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import type { DocumentRecord } from "@/lib/documents";
import { PresentationToolbar, PresentationControls, PresentationHistory } from "./toolbar";
import { needsPresentationSlidePaste, presentationClipboard } from "./clipboard";
import { PresentationRailMenu } from "./rail-context-menu";
import { SlideRail } from "./rail";
import { SlideNavigation } from "./navigation";
import { SpeakerNotes } from "./notes";
import { PresentationContextMenu } from "./context-menu";
import { PresentationShow } from "./slideshow";
import { printPresentation } from "./print";
import { PresentationLinkEditor } from "./link";
import { usePresentationValue } from "./state";
import { ShapeDrawing, ShapeDrawingLayer } from "./drawing";
import { PresentationTableControls } from "./table-controls";
import { PresentationFind } from "./find";
import { handlePresentationShortcut, stepPresentationZoom, usePresentationCommands, type PresentationShortcutControls } from "./shortcuts";
import "@pptx-editor.dev/core/styles/editor.css";
import "./presentation-editor.css";

export { preloadPresentationEngine, preloadPresentationBytes } from "@/lib/presentation";

type Props = { doc: DocumentRecord; fullscreen?: boolean; leading?: ReactNode; trailing?: ReactNode };
const fitValue = (snapshot: EditorSnapshot) => snapshot.fitZoom;
export default function PresentationEditor(props: Props) { return <ShapeDrawing key={props.doc.id}><PresentationSession key={props.doc.id} {...props} /></ShapeDrawing>; }
function PresentationSession({ doc, fullscreen, leading, trailing }: Props) {
  const session = useMemo(() => openWordDocument(doc), [doc.id]);
  const read = useMemo(() => {
    let previous = session.getSnapshot();
    return () => {
      const next = session.getSnapshot();
      if (previous.bytes !== next.bytes || previous.revision !== next.revision || previous.downloading !== next.downloading || (!previous.bytes !== !next.bytes) || previous.error !== next.error) previous = next;
      return previous;
    };
  }, [session]);
  const state = useSyncExternalStore(session.subscribe, read);
  const editor = useMemo(() => createPptxEditor({ ...installPresentationEngine(), zoom: readDocumentZoom(doc.id) ?? "fit", mode: "view", translate: key => key === "canvas.ariaLabel" ? "Slide canvas" : key === "canvas.inputAriaLabel" ? "Slide text" : key }), []);
  const lifetime = useRef(0);
  const attached = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [owned, setOwned] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [pan, setPan] = useState(false);
  const fit = usePresentationValue(editor, fitValue);
  useEffect(() => { if (fit) setPan(false); }, [fit]);
  const activity = useRef(performance.now());
  const interacting = useRef(false);
  const plainPaste = useRef(false);
  const [presenting, setPresenting] = useState<"start" | "current" | null>(null);
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [history, setHistory] = useState<HTMLElement | null>(null);
  const savedRevision = useRef(0);
  const loadedBytes = useRef<Uint8Array | null>(null);
  const loadedRevision = useRef(-1);
  const saving = useMemo(() => backgroundPresentationSave(editor), [editor]);
  // The deck's own citation style; each save writes it, and choosing one is a change to save.
  const ownStyle = useMemo(() => documentStyle(), [doc.id]);
  const styleChanged = useRef(false);
  const serializer = useMemo(() => async (mode: "background" | "immediate") => {
    while (mode === "background" && host.current?.isConnected && (interacting.current || performance.now() - activity.current < 1500)) await new Promise(resolve => setTimeout(resolve, 100));
    editor.commitComposition();
    const revision = editor.snapshot().revision;
    const styled = styleChanged.current;
    let bytes = await saving.save();
    if (bytes && ownStyle.needsWrite) bytes = await withDocumentReferences(bytes, ownStyle.references()).catch(() => bytes);
    if (bytes) { savedRevision.current = revision; if (styled) styleChanged.current = false; }
    return bytes;
  }, [editor, saving, ownStyle]);
  useLayoutEffect(() => {
    setHeader(fullscreen ? document.getElementById("pdf-toolbar") : null);
    setHistory(fullscreen ? document.getElementById("history-actions") : null);
  }, [fullscreen]);
  useEffect(() => watchWriteAdmission(setBlocked), []);
  useEffect(() => { void session.refresh(doc); }, [session, doc.id, doc.contentId, doc.available]);
  useEffect(() => { if (state.downloading) requestSyncedFile(doc.contentId); }, [state.downloading, doc.contentId]);
  useLayoutEffect(() => {
    const generation = ++lifetime.current;
    attached.current = true;
    saving.activate();
    if (host.current) editor.attach(host.current);
    return () => {
      // detach publishes synchronously while this DOM and its passive claim
      // subscription still exist. Retiring views must not reclaim the lease.
      attached.current = false;
      const saved = session.detach(serializer);
      editor.detach(); saving.dispose();
      // StrictMode immediately reattaches this instance. Real unmounts wait for
      // the final capture, including a worker-save fallback, before disposal.
      void saved.finally(() => { if (lifetime.current === generation) editor.destroy(); });
    };
  }, [editor, session, serializer, saving]);
  useLayoutEffect(() => {
    let cancelled = false;
    if (!state.bytes) return;
    if (session.serializer === serializer && loadedRevision.current === state.revision) { loadedBytes.current = state.bytes; return; }
    setError(null);
    editor.commitComposition();
    editor.setMode("view"); setOwned(false); loadedBytes.current = null;
    const source = state.bytes;
    readDocumentReferences(source).then(({ style, citations }) => ownStyle.load(style, citations), () => ownStyle.load(null));
    performance.mark("pptx:host-load");
    if (state.bytes) void editor.load(state.bytes, { startSlide: Math.max(0, Number(localStorage.getItem(`presentation-slide-${doc.id}`)) || 0) }).then(result => {
      if (cancelled) return;
      if (!result.ok) { setError("This presentation could not be opened."); return; }
      savedRevision.current = editor.snapshot().revision; loadedBytes.current = source; loadedRevision.current = state.revision;
      const claim = () => { if (attached.current && host.current?.isConnected && !(editor.snapshot().pendingSlides ?? 0)) setOwned(session.attach(serializer, () => editor.hasPendingComposition() || editor.snapshot().revision !== savedRevision.current || styleChanged.current, loadedBytes.current, () => editor.hasPendingComposition())); };
      claim(); setOpened(true);
    }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { cancelled = true; };
  }, [editor, state.bytes, state.revision, session, serializer, doc.id]);
  useEffect(() => {
    let revision = editor.snapshot().revision;
    let slide = editor.snapshot().currentSlide;
    let zoom = editor.snapshot().fitZoom ? null : editor.snapshot().zoom;
    return editor.subscribe(() => {
      const next = editor.snapshot();
      const manualZoom = next.fitZoom ? null : next.zoom;
      if (next.status === "ready" && manualZoom !== zoom) {
        zoom = manualZoom;
        saveDocumentZoom(doc.id, zoom);
      }
      if (next.status === "ready" && next.currentSlide !== slide) { slide = next.currentSlide; localStorage.setItem(`presentation-slide-${doc.id}`, String(slide)); }
      if (next.status === "ready" && next.revision !== revision) {
        revision = next.revision; activity.current = performance.now();
        if (session.serializer === serializer) session.change(serializer);
      }
    });
  }, [editor, session, serializer, doc.id]);
  useEffect(() => {
    const claim = () => { if (attached.current && host.current?.isConnected && loadedBytes.current && editor.snapshot().status === "ready" && !(editor.snapshot().pendingSlides ?? 0)) setOwned(session.attach(serializer, () => editor.hasPendingComposition() || editor.snapshot().revision !== savedRevision.current || styleChanged.current, loadedBytes.current, () => editor.hasPendingComposition())); };
    const offSession = session.subscribe(claim), offEditor = editor.subscribe(claim);
    return () => { offSession(); offEditor(); };
  }, [editor, session, serializer]);
  useLayoutEffect(() => { editor.setMode(owned && !blocked && !state.downloading && loadedBytes.current !== null && loadedRevision.current === state.revision ? "edit" : "view"); }, [editor, owned, blocked, state.downloading, state.revision]);
  useEffect(() => {
    const flush = () => { void session.flush(true); };
    const hidden = () => { if (document.hidden) flush(); };
    const unload = (event: BeforeUnloadEvent) => {
      if (session.getSnapshot().pending || editor.hasPendingComposition() || editor.snapshot().revision !== savedRevision.current) { event.preventDefault(); event.returnValue = ""; flush(); }
    };
    document.addEventListener("visibilitychange", hidden); window.addEventListener("pagehide", flush); window.addEventListener("beforeunload", unload);
    return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", flush); window.removeEventListener("beforeunload", unload); };
  }, [editor, session]);
  useEffect(() => { const up = () => { interacting.current = false; activity.current = performance.now(); }; window.addEventListener("pointerup", up, true); window.addEventListener("pointercancel", up, true); return () => { window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", up, true); }; }, []);
  useEffect(() => {
    const element = host.current; if (!element) return;
    let wheel = 0; let lastPage = 0; let touch: { x: number; y: number } | null = null;
    const page = (direction: number) => { const s = editor.snapshot(); editor.goToSlide(Math.max(0, Math.min(s.slides.length - 1, s.currentSlide + direction))); };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || !editor.snapshot().fitZoom || element.clientWidth > 650) return;
      event.preventDefault(); event.stopPropagation();
      if (performance.now() - lastPage < 350) return;
      wheel += event.deltaY;
      if (Math.abs(wheel) > 80) { page(wheel > 0 ? 1 : -1); wheel = 0; lastPage = performance.now(); }
    };
    const start = (event: TouchEvent) => {
      const s = editor.snapshot();
      const first = event.touches[0];
      // In edit mode the same gesture can move an object or select across the slide.
      touch = event.touches.length === 1 && s.mode === "view" && s.fitZoom ? { x: first.clientX, y: first.clientY } : null;
    };
    const end = (event: TouchEvent) => { const first = event.changedTouches[0]; if (touch && first && editor.snapshot().selection.kind === "none" && Math.abs(first.clientX - touch.x) > 80 && Math.abs(first.clientY - touch.y) < 50) page(first.clientX < touch.x ? 1 : -1); touch = null; };
    const cancel = () => { touch = null; };
    let textPress: number | null = null;
    const beginTextPress = (event: PointerEvent) => {
      if (event.pointerType === "touch" && event.isPrimary) {
        textPress = element.ownerDocument.activeElement?.matches(".pptx-surface__input") ? null : event.pointerId;
      }
    };
    const endTextPress = (event: PointerEvent) => {
      if (textPress !== event.pointerId) return;
      textPress = null;
      if (event.type === "pointercancel" || editor.snapshot().mode === "view") return;
      const input = element.ownerDocument.activeElement;
      // WebKit opens the software keyboard during the trusted touch release.
      // The slide engine already selected the caret and focused its input on press.
      if (input instanceof HTMLTextAreaElement && element.contains(input) && input.matches(".pptx-surface__input")) {
        input.blur();
        input.focus({ preventScroll: true });
      }
    };
    if (IS_IOS) {
      element.addEventListener("pointerdown", beginTextPress, true);
      element.addEventListener("pointerup", endTextPress);
      element.addEventListener("pointercancel", endTextPress);
    }
    element.addEventListener("touchcancel", cancel, { passive: true });
    element.addEventListener("wheel", onWheel, { capture: true, passive: false }); element.addEventListener("touchstart", start, { passive: true }); element.addEventListener("touchend", end, { passive: true });
    return () => {
      element.removeEventListener("pointerdown", beginTextPress, true);
      element.removeEventListener("pointerup", endTextPress);
      element.removeEventListener("pointercancel", endTextPress);
      element.removeEventListener("touchcancel", cancel);
      element.removeEventListener("wheel", onWheel, true);
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchend", end);
    };
  }, [editor]);
  const shortcutControls = useRef<PresentationShortcutControls>(null!);
  const trigger = (id: "shape" | "table") => {
    const button = root.current?.querySelector<HTMLButtonElement>(`[data-presentation-insert] button[aria-label="${{ shape: "Shape", table: "Table" }[id]}"]`);
    button?.click();
  };
  shortcutControls.current = {
    image: () => root.current?.querySelector<HTMLInputElement>("[data-presentation-insert] input[type=file]")?.click(),
    shape: () => trigger("shape"),
    table: () => trigger("table"),
    link: () => window.dispatchEvent(new CustomEvent("presentation-link", { detail: editor })),
    find: () => root.current?.dispatchEvent(new CustomEvent("presentation-find", { detail: false })),
    replace: () => root.current?.dispatchEvent(new CustomEvent("presentation-find", { detail: true })),
    print: () => { void printPresentation(editor).catch(error => toast.error(String(error))); },
    save: () => { void session.flush(true); },
    fit: () => editor.setZoom("fit"),
    actualSize: () => editor.setZoom(1),
    zoomIn: () => stepPresentationZoom(editor, 1),
    zoomOut: () => stepPresentationZoom(editor, -1),
    previousSlide: () => editor.goToSlide(editor.snapshot().currentSlide - 1),
    nextSlide: () => editor.goToSlide(editor.snapshot().currentSlide + 1),
    present: () => setPresenting("current"),
    presentStart: () => setPresenting("start"),
  };
  usePresentationCommands(editor, root, shortcutControls, presenting !== null);
  const readError = !state.bytes && !state.downloading ? state.error : null;
  const loadError = error || readError;
  const opening = !opened && !loadError;
  const railId = useId();
  useEffect(() => {
    if (!IS_IOS || !railOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".presentation-rail, .presentation-slide-picker, [data-slot=dropdown-menu-content]")) setRailOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      const trigger = root.current?.querySelector<HTMLButtonElement>(".presentation-slide-picker");
      if (!trigger?.getClientRects().length) return;
      setRailOpen(false);
      trigger.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [railOpen]);
  const controls = <PresentationControls editor={editor} flushForDownload={() => session.flushForDownload()} present={from => { if (IS_IOS && document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur(); setPresenting(from); }} find={replace => shortcutControls.current[replace ? "replace" : "find"]()} beside={trailing} />;
  return <div ref={root} className="pptx-editor presentation-editor flex h-full min-h-0 min-w-0 flex-1 flex-col" data-presentation-ios={IS_IOS || undefined} data-document-id={doc.id} data-rail-open={railOpen} data-presentation-pan={IS_IOS && pan && !fit} onCompositionStartCapture={() => { if (session.serializer === serializer) session.change(serializer); }} onPointerDownCapture={() => { interacting.current = true; activity.current = performance.now(); }} onKeyDownCapture={event => {
      activity.current = performance.now();
      if (!presenting && root.current && handlePresentationShortcut(event.nativeEvent, editor, root.current, shortcutControls.current)) {
        event.preventDefault(); event.stopPropagation(); return;
      }
      plainPaste.current = !presenting && !event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) &&
        event.shiftKey && event.key.toLowerCase() === "v" && event.target instanceof Node && !!host.current?.contains(event.target);
      if (plainPaste.current) event.stopPropagation();
    }} onPasteCapture={event => {
      const target = event.target;
      if (!(target instanceof Element) || editor.snapshot().mode === "view" || presenting) return;
      const canvas = host.current?.contains(target);
      const rail = target.closest<HTMLElement>(".presentation-slide-list");
      if (!canvas && !rail) return;
      if ((!canvas || !plainPaste.current) && event.isTrusted && needsPresentationSlidePaste(event.clipboardData)) {
        event.preventDefault(); event.stopPropagation();
        void presentationClipboard(editor, "paste", rail); return;
      }
      if (!plainPaste.current || !canvas) return;
      plainPaste.current = false; event.preventDefault(); event.stopPropagation();
      const text = event.clipboardData.getData("text/plain");
      if (text) editor.exec({ type: "pasteText", paragraphs: textClipboardParagraphs({ text }) });
    }} onKeyDown={event => { if (event.defaultPrevented) event.stopPropagation(); }}>
    {history && createPortal(<PresentationHistory editor={editor} />, history)}
    <div className="presentation-edit-controls">
    {header ? createPortal(<>{leading}{controls}</>, header) : <div className="presentation-header">{!fullscreen && <PresentationHistory editor={editor} />}{leading}{!IS_IOS && !leading && <span className="min-w-0 flex-1 truncate text-sm">{doc.name}</span>}{controls}</div>}
    <PresentationToolbar editor={editor} moduleId={doc.moduleId} documentStyle={ownStyle} onStyleChanged={() => { styleChanged.current = true; session.change(serializer); }} />
    </div>
    {opened && !loadError && state.error && state.bytes && <p role="alert" className="max-h-24 overflow-auto px-3 py-1 text-sm text-destructive [overflow-wrap:anywhere]">{state.error}</p>}
    {opened && !owned && state.bytes && session.serializer && session.serializer !== serializer && <p className="px-3 py-1 text-xs text-muted-foreground">Open for editing in another pane</p>}
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {(loadError || opening) && <DocumentOpenState moduleId={doc.moduleId} showBack={!leading && (!!loadError || !doc.available)}
        waiting={opening} retry={readError ? () => { void session.refresh(doc); } : undefined}
        message={loadError || (!doc.available ? "Waiting for this presentation to download…" : "Opening presentation…")} />}
    <div className="presentation-body" inert={!!loadError || opening}><div className="pptx-rail presentation-rail-marker"><PresentationRailMenu editor={editor}><SlideRail editor={editor} id={railId} open={railOpen} close={() => setRailOpen(false)} /></PresentationRailMenu></div><div className="presentation-main">
      <PresentationContextMenu editor={editor}><div ref={host} className="pptx-canvas presentation-canvas" onPointerDownCapture={event => {
        if (IS_IOS && pan && !fit && event.pointerType === "touch") event.stopPropagation();
      }} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy"; } }} onDrop={async event => {
        const image = [...event.dataTransfer.files].find(file => file.type.startsWith("image/"));
        if (!image || editor.snapshot().mode === "view") return;
        event.preventDefault(); event.stopPropagation();
        const handle = JSON.stringify(editor.getDocumentHandle()); const slide = editor.snapshot().currentSlide;
        try {
          const bytes = new Uint8Array(await image.arrayBuffer()); const bitmap = await createImageBitmap(image);
          try { if (handle === JSON.stringify(editor.getDocumentHandle()) && slide === editor.snapshot().currentSlide) { editor.exec({ type: "insertImage", bytes, mime: image.type, width: bitmap.width, height: bitmap.height }); editor.focus(); } }
          finally { bitmap.close(); }
        } catch { toast.error("This picture could not be opened."); }
      }} /><ShapeDrawingLayer editor={editor} /></PresentationContextMenu>
      <PresentationFind editor={editor} /><PresentationLinkEditor editor={editor} /><PresentationTableControls editor={editor} />
      <SpeakerNotes editor={editor} documentId={doc.id} navigation={<SlideNavigation editor={editor} railId={railId} railOpen={railOpen} toggleRail={() => setRailOpen(value => !value)} pan={pan} togglePan={IS_IOS && !fit ? () => setPan(value => !value) : undefined} />} />
    </div></div>
    </div>
    {presenting && <PresentationShow editor={editor} from={presenting} close={() => setPresenting(null)} />}
  </div>;
}
