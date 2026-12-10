import { acceptsDocument } from "@/lib/document-kinds";
import { dropPdfs } from "./add-pdf";
import { useBankGate } from "@/lib/question-bank";
import { setOpenedModule, useModulePage } from "@/lib/store";
import { QuestionBank } from "./question-bank";
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, Maximize2 } from "lucide-react";
import { useDocuments } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { updatePdfPane, usePdfPane } from "@/lib/pdf-pane";
import { acceptsPdfShortcut, action, formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { registerCommand } from "@/lib/commands";
import { PdfFileList } from "./pdf-file-list";
import { DocumentViewer } from "./document-viewer";
import { PdfQuoteNavigation } from "@/lib/pdf-quote-navigation";
import { PdfQuoteControls } from "./pdf-quote-controls";
import { ToolButton } from "./ui/tool-button";

// No fixed cap: on wide screens the pane may grow until the notes keep 360px.
const MIN_MAIN = 360;
const clampWidth = (width: number) => Math.max(320, Math.min(4000, width));
const paneWidth = (width: number) => `min(${width}px, max(320px, calc(100% - ${MIN_MAIN}px)))`;

export function NoteWithPdfs({ moduleId, children, showModulePage = true }: { moduleId: string; children: ReactNode; showModulePage?: boolean }) {
  const bankEnabled = useBankGate();
  const modulePage = useModulePage(moduleId);
  useEffect(() => { setOpenedModule(moduleId); }, [moduleId]);
  const { data: docs = [] } = useDocuments(moduleId);
  const pane = usePdfPane(moduleId);
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const resize = useRef<{ pointer: number; element: HTMLDivElement; width: number; right: number; left: number; dividerWidth: number; maxWidth: number; cleanup: () => void } | null>(null);
  const finishResize = useCallback((commit = true) => {
    const drag = resize.current;
    if (!drag) return;
    resize.current = null;
    drag.cleanup();
    if (drag.element.hasPointerCapture(drag.pointer)) drag.element.releasePointerCapture(drag.pointer);
    if (commit) updatePdfPane(moduleId, { width: drag.width });
  }, [moduleId]);
  useEffect(() => () => finishResize(false), [finishResize, pane.open]);
  // A remembered file that was since deleted falls back to the list.
  const active = docs.find(doc => doc.id === pane.active);
  const open = pane.open;
  // The pane's width depends on its container (paneWidth uses %), so publish
  // the measured width for page-level overlays positioned beside it.
  const aside = useRef<HTMLElement>(null);
  // Set before paint on every width change; the observer covers window resizes.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const element = aside.current;
    if (!open || !element) { root.setProperty("--pdf-pane-width", "0px"); return () => root.removeProperty("--pdf-pane-width"); }
    const publish = () => root.setProperty("--pdf-pane-width", `${element.getBoundingClientRect().width}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => { observer.disconnect(); root.removeProperty("--pdf-pane-width"); };
  }, [open, pane.width]);
  useEffect(() => registerCommand({ id: "pdf.toggle-pane", title: "Toggle files panel", keywords: ["pdf"],
    run: () => updatePdfPane(moduleId, { open: !pane.open }) }), [moduleId, pane.open]);
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, action("pdf.toggle-pane").keys) || !acceptsPdfShortcut(event, [root.current])) return;
      event.preventDefault(); event.stopPropagation();
      updatePdfPane(moduleId, { open: !pane.open });
    };
    window.addEventListener("keydown", toggle, true);
    return () => window.removeEventListener("keydown", toggle, true);
  }, [moduleId, pane.open]);
  return <div ref={root} onDragOverCapture={event => { if (Array.from(event.dataTransfer.items).some(item => item.kind === "file" && /pdf|word|officedocument|msword/.test(item.type))) event.preventDefault(); }} onDropCapture={event => {
    const files = Array.from(event.dataTransfer.files).filter(file => acceptsDocument(file.name));
    if (!files.length) return;
    event.preventDefault(); event.stopPropagation(); dropPdfs(files, moduleId);
  }} data-pdf-note={moduleId} className="relative flex h-full min-h-0 flex-col"><PdfQuoteNavigation moduleId={moduleId} /><PdfQuoteControls moduleId={moduleId} /><div className="note-with-pdfs flex min-h-0 min-w-0 flex-1">
    <div className="app-scroll-container min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-8">{showModulePage && bankEnabled && modulePage === "questions" ? <QuestionBank moduleId={moduleId} headerToolbar onOpenSource={documentId => updatePdfPane(moduleId, { open: true, active: documentId })} /> : children}</div>
    {open && <>
      <div role="separator" aria-label="Resize files panel" aria-orientation="vertical" aria-valuenow={pane.width} aria-valuemin={320} aria-valuemax={4000} tabIndex={0} className="relative w-1 shrink-0 touch-none cursor-col-resize bg-border hover:bg-primary focus-visible:bg-primary focus-visible:outline-none" onKeyDown={event => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); finishResize(false); updatePdfPane(moduleId, { width: clampWidth(pane.width + (event.key === "ArrowLeft" ? 20 : -20)) }); }
      }} onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || resize.current) return;
        event.preventDefault(); event.stopPropagation();
        const element = event.currentTarget;
        const parent = element.parentElement;
        const preview = guide.current;
        if (!parent || !preview) return;
        const bounds = element.getBoundingClientRect();
        const right = parent.getBoundingClientRect().right;
        preview.style.transform = "translate3d(0, 0, 0)";
        preview.hidden = false;
        element.setPointerCapture(event.pointerId);
        // Override explicit textLayer selection rules too, including WebKit's.
        // Removing this sheet restores existing styles without rewriting them.
        const sheet = document.createElement("style");
        sheet.textContent = "html, html body, html body * { user-select: none !important; -webkit-user-select: none !important; cursor: col-resize !important; }";
        document.head.append(sheet);
        const preventSelection = (event: Event) => event.preventDefault();
        document.addEventListener("selectstart", preventSelection, true);
        document.addEventListener("dragstart", preventSelection, true);
        resize.current = { pointer: event.pointerId, element, width: pane.width, right, left: bounds.left, dividerWidth: bounds.width,
          maxWidth: Math.max(320, right - (element.parentElement?.getBoundingClientRect().left ?? 0) - MIN_MAIN), cleanup: () => {
          preview.hidden = true;
          preview.style.removeProperty("transform");
          sheet.remove();
          document.removeEventListener("selectstart", preventSelection, true);
          document.removeEventListener("dragstart", preventSelection, true);
        } };
      }} onPointerMove={event => {
        const drag = resize.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        event.preventDefault(); event.stopPropagation();
        drag.width = clampWidth(drag.right - event.clientX);
        // Preview the final boundary without resizing either viewport or canvas.
        const offset = drag.right - Math.min(drag.width, drag.maxWidth) - drag.dividerWidth - drag.left;
        if (guide.current) guide.current.style.transform = `translate3d(${offset}px, 0, 0)`;
      }} onPointerUp={event => {
        if (resize.current?.pointer !== event.pointerId) return;
        event.preventDefault(); event.stopPropagation(); finishResize();
      }} onPointerCancel={event => { if (resize.current?.pointer === event.pointerId) finishResize(false); }}
      onLostPointerCapture={event => { if (resize.current?.pointer === event.pointerId) finishResize(false); }}
      onClick={event => { event.preventDefault(); event.stopPropagation(); }}>
        <div ref={guide} hidden aria-hidden="true" className="pointer-events-none absolute inset-0 z-50 bg-primary shadow-sm" style={{ transition: "none", willChange: "transform" }} />
      </div>
      <aside ref={aside} aria-label="Files" className="flex min-h-0 shrink-0 flex-col bg-background" style={{ width: paneWidth(pane.width) }}>
        {active ? <div className="min-h-0 flex-1"><DocumentViewer key={active.id} doc={active}
          leading={<>
            <ToolButton label="All files" onClick={() => updatePdfPane(moduleId, { active: null })}><ChevronLeft /></ToolButton>
            <span className="min-w-0 truncate text-sm">{documentName(active.name)}</span>
          </>}
          trailing={<>
            <ToolButton label="Open full screen" hint={formatKeys(action("pdf.open-fullscreen").keys)} onClick={() => void navigate({ to: "/files/$documentId", params: { documentId: active.id } })}><Maximize2 /></ToolButton>
          </>} /></div> : <PdfFileList moduleId={moduleId} docs={docs} />}
      </aside>
    </>}
  </div></div>;
}
