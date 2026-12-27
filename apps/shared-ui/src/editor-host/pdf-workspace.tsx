import type { Editor } from "@tiptap/core";
import { beginHostNavigation, editorHost } from "@/lib/editor-host";
import { revealCaret } from "./scroll";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useActiveEditor } from "@/lib/active-editor-context";
import { postNativeEvent } from "@/lib/backend";
import { documentName } from "@/lib/pdf-state";
import { updatePdfPane, usePdfPane } from "@/lib/pdf-pane";
import { documentsKey, useDocuments } from "@/lib/use-documents";
import { queryClient } from "@/lib/query-client";
import { PdfQuoteNavigation } from "@/lib/pdf-quote-navigation";
import { PdfQuoteControls } from "@/components/pdf-quote-controls";
import { IS_IPAD } from "@/lib/platform";
import { PdfPaneDivider } from "@/components/resizable-pdf-pane";
import { PdfFileList } from "@/components/pdf-file-list";
import { DocumentViewer } from "@/components/document-viewer";
import { pdfReaderControls } from "@/lib/pdf-reader-controls";
import { acceptsPdfShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import type { EditorApi, PdfCommand, PdfReaderState } from "./protocol";

export type NativePdfActions = Pick<EditorApi, "toggleFiles" | "refreshDocuments" | "pdfCommand"> & { closeFiles(): void };

function PdfPanel({ moduleId }: { moduleId: string }) {
  const { data: docs = [] } = useDocuments();
  const pane = usePdfPane(moduleId);
  const doc = docs.find(doc => doc.id === pane.active && doc.moduleId === moduleId);
  return doc ? <DocumentViewer key={doc.id} doc={doc} nativeTools paneModuleId={IS_IPAD ? moduleId : undefined} />
    : <PdfFileList moduleId={moduleId} hideHeader />;
}

function FullscreenPdf({ documentId, noteModuleId }: { documentId: string; noteModuleId: string | null }) {
  const { data: docs, error } = useDocuments();
  const doc = docs?.find(doc => doc.id === documentId);
  const page = useRouterState({ select: state => state.location.search.page });
  const initialPage = typeof page === "number" && Number.isSafeInteger(page) && page > 0 ? page : undefined;
  const libraryPreview = IS_IPAD && noteModuleId === null && doc?.kind === "pdf";
  return doc ? <div className="min-h-0 flex-1"><DocumentViewer key={`${doc.id}:${initialPage ?? "saved"}`} doc={doc} fullscreen filesPreview={libraryPreview} nativeTools={!!doc.moduleId || libraryPreview || (IS_IPAD && !!noteModuleId)} quoteInNote={!!doc.moduleId && doc.moduleId !== noteModuleId} initialPage={initialPage} /></div>
    : <p role={error ? "alert" : "status"} className="p-4 text-sm text-muted-foreground">{error?.message ?? (docs ? "Source PDF is no longer available. Your saved quote is still available." : "Loading document…")}</p>;
}

/** The note stays mounted, with the native host's original scroll container. */
export function NativePdfWorkspace({ moduleId, actions, children, sourceDocumentId, onCloseSource, questions = false }: { moduleId: string | null; actions: Ref<NativePdfActions>; children: ReactNode; sourceDocumentId?: string | null; onCloseSource?: () => void; questions?: boolean }) {
  const pane = usePdfPane(moduleId ?? "", { worksheetSurfaceVisible: questions });
  const router = useRouter();
  const location = useRouterState({ select: state => state.location });
  const routedDocumentId = useRouterState({ select: state => {
    const match = state.matches.find(match => "documentId" in match.params);
    return match && "documentId" in match.params ? match.params.documentId : null;
  } });
  const documentId = sourceDocumentId ?? routedDocumentId;
  const { activeEditor } = useActiveEditor();
  const host = useRef<HTMLDivElement>(null);
  const [insertedEditor, setInsertedEditor] = useState<Editor | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const wide = workspaceWidth >= (IS_IPAD ? 700 : 900);
  const maxWidth = Math.max(320, workspaceWidth - 360);
  const fileWidth = Math.min(maxWidth, Math.max(320, Math.round(pane.splitRatio !== undefined
    ? workspaceWidth * pane.splitRatio : Math.min(560, workspaceWidth * .42))));
  const resizeFiles = useCallback((width: number) => {
    if (moduleId && workspaceWidth && width !== fileWidth) {
      updatePdfPane(moduleId, { splitRatio: Math.min(width, maxWidth) / workspaceWidth });
    }
  }, [moduleId, workspaceWidth, maxWidth, fileWidth]);
  const [focused, setFocused] = useState(false);
  const open = !!documentId || !!moduleId && pane.open;
  const coveringNote = open && (!!documentId || !wide);
  useEffect(() => {
    if (coveringNote || !insertedEditor) return;
    const frame = requestAnimationFrame(() => {
      if (activeEditor?.editor === insertedEditor) revealCaret(insertedEditor.view, "insertion");
      setInsertedEditor(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [coveringNote, insertedEditor, activeEditor?.editor]);
  const current = useRef({ moduleId, pdf: documentId ?? pane.active });
  current.current = { moduleId, pdf: documentId ?? pane.active };
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => setWorkspaceWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    postNativeEvent("pdfState", { moduleId, open, coveringNote, focused: open && focused });
  }, [moduleId, open, coveringNote, focused]);
  useEffect(() => { if (coveringNote) activeEditor?.editor.view.dom.blur(); }, [coveringNote, activeEditor?.editor]);
  const showNote = () => {
    if (sourceDocumentId) { onCloseSource?.(); return; }
    if (moduleId) updatePdfPane(moduleId, { open: false });
    setFocused(false);
    if (questions) void router.navigate({ to: "/" });
    else if (moduleId) void router.navigate({ to: "/$moduleId", params: { moduleId } });
    else void router.navigate({ to: "/" });
  };
  const toggleFiles = () => {
    if (!moduleId) return;
    if (documentId) showNote();
    else updatePdfPane(moduleId, { open: !pane.open });
  };
  // The native toolbar draws the reader's controls from this state.
  const { data: allDocs = [] } = useDocuments();
  const controls = useSyncExternalStore(pdfReaderControls.subscribe, pdfReaderControls.get);
  const activeId = documentId ?? (pane.open ? pane.active : null);
  const activeDoc = allDocs.find(doc => doc.id === activeId);
  const readerModuleId = activeDoc?.moduleId ?? moduleId;
  const files = allDocs.filter(doc => doc.moduleId === readerModuleId);
  const view = controls && controls.documentId === activeId ? controls.state : null;
  const libraryPdf = IS_IPAD && !!routedDocumentId && !moduleId && activeDoc?.kind === "pdf";
  const reader: PdfReaderState | null = open && (readerModuleId || libraryPdf) ? {
    // Native validates note-reader events against the note displaying the pane.
    moduleId: (IS_IPAD && !questions ? moduleId ?? readerModuleId : readerModuleId) ?? "",
    activeId: activeDoc ? activeDoc.id : null, title: activeDoc ? documentName(activeDoc.name) : "Files", fullscreen: !!documentId,
    files: files.map(doc => ({ id: doc.id, name: documentName(doc.name) })),
    supportsReaderTools: view !== null,
    page: view?.page ?? 0, pageCount: view?.pageCount ?? 0, zoom: view?.zoom ?? 100,
    selecting: view?.selecting ?? false, annotating: view?.annotating ?? false, canSelect: view?.canSelect ?? false,
    questionCropping: view?.questionCropping ?? false, canCropQuestion: view?.canCropQuestion ?? false,
    drawingTool: view?.drawingTool ?? "read", drawingColor: view?.drawingColor ?? "#000000",
    drawingWidthHalfPoints: view?.drawingWidthHalfPoints ?? 5,
    canDraw: view?.canDraw ?? false, canUndo: view?.canUndo ?? false, canRedo: view?.canRedo ?? false,
    canAnnotate: view?.canAnnotate ?? false, canZoomIn: view?.canZoomIn ?? false, canZoomOut: view?.canZoomOut ?? false,
  } : null;
  const readerJson = JSON.stringify(reader);
  useEffect(() => { postNativeEvent("pdfReader", JSON.parse(readerJson)); }, [readerJson]);
  const pdfCommand = (command: PdfCommand, value?: string | number | null) => {
    const reader = pdfReaderControls.get()?.actions;
    switch (command) {
      case "showFiles": if (documentId) showNote(); if (moduleId) updatePdfPane(moduleId, { open: true, active: null }); break;
      case "openFile": if (typeof value === "string") { if (documentId) void router.navigate({ to: "/files/$documentId", params: { documentId: value } }); else if (moduleId) updatePdfPane(moduleId, { open: true, active: value }); } break;
      case "zoomIn": reader?.zoomIn(); break;
      case "zoomOut": reader?.zoomOut(); break;
      case "toggleSelect": reader?.toggleSelect(); break;
      case "setDrawingTool": if (value === "read" || value === "pen" || value === "eraser" || value === "text") reader?.setDrawingTool(value); break;
      case "setDrawingWidth": if (typeof value === "number") reader?.setDrawingWidth(value); break;
      case "setDrawingColor": if (typeof value === "string") reader?.setDrawingColor(value); break;
      case "undo": reader?.undo(); break;
      case "redo": reader?.redo(); break;
      case "toggleAnnotate": reader?.toggleAnnotate(); break;
      case "toggleQuestionCrop": reader?.toggleQuestionCrop(); break;
      case "toggleFind": reader?.toggleFind?.(); break;
      case "goToPage": if (typeof value === "number") reader?.goToPage(value); break;
      case "openFullscreen": if (activeId) void router.navigate({ to: "/files/$documentId", params: { documentId: activeId } }); break;
      case "openBeside":
        if (questions && activeId && readerModuleId) {
          updatePdfPane(readerModuleId, { open: true, active: activeId });
          onCloseSource?.();
          void router.navigate({ to: "/" });
        } else if (IS_IPAD && !reader && activeId && moduleId && moduleId === readerModuleId) {
          updatePdfPane(moduleId, { open: true, active: activeId });
          void router.navigate({ to: "/$moduleId", params: { moduleId } });
        } else if (IS_IPAD && documentId && moduleId && activeDoc && activeDoc.moduleId !== moduleId) {
          // The beside pane lists only this note's files, so a mentioned file from elsewhere returns to the note.
          showNote();
        } else reader?.openBeside();
        break;
      case "backToNote": showNote(); break;
    }
  };
  useImperativeHandle(actions, () => ({ toggleFiles, pdfCommand, closeFiles() { if (open) showNote(); }, async refreshDocuments(id) {
    await queryClient.invalidateQueries({ queryKey: documentsKey });
    if (id === current.current.moduleId) updatePdfPane(id, { open: true, active: null });
  } }));
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if (!moduleId || !matchesShortcut(event, action("pdf.toggle-pane").keys) || !acceptsPdfShortcut(event, [host.current])) return;
      event.preventDefault(); event.stopPropagation(); toggleFiles();
    };
    window.addEventListener("keydown", toggle, true);
    return () => window.removeEventListener("keydown", toggle, true);
  }, [moduleId, pane.open, documentId]);
  return <div ref={host} data-pdf-note={moduleId ?? undefined} data-covering-note={coveringNote} data-wide={wide} className="native-editor-workspace" onFocusCapture={event => setFocused(!!(event.target instanceof Element && event.target.closest(".native-pdf-pane")))} onPointerDownCapture={event => setFocused(!!(event.target instanceof Element && event.target.closest(".native-pdf-pane")))}>
    {children}
    {moduleId && <><PdfQuoteNavigation moduleId={moduleId} onReveal={() => { if (coveringNote) showNote(); }} /><PdfQuoteControls moduleId={moduleId} onInserted={() => {
      const editor = activeEditor?.editor;
      const container = editor && editorHost.scrollContainer(editor.view.dom);
      if (container) beginHostNavigation(container);
      setInsertedEditor(editor ?? null);
      if (coveringNote && router.state.location === location && current.current.moduleId === moduleId && current.current.pdf === (documentId ?? pane.active)) showNote();
    }} /></>}
    {open && !coveringNote && <PdfPaneDivider width={fileWidth} touchMax={maxWidth} onWidthChange={resizeFiles} />}
    {open && <aside aria-label="Files" style={coveringNote ? undefined : { width: fileWidth }} className={`native-pdf-pane ${coveringNote ? "native-pdf-cover" : "native-pdf-beside"}`}>
      {documentId ? <FullscreenPdf documentId={documentId} noteModuleId={moduleId} /> : moduleId && <PdfPanel moduleId={moduleId} />}
    </aside>}
  </div>;
}
