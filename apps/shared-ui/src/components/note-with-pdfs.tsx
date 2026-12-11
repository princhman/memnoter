import { acceptsDocument } from "@/lib/document-kinds";
import { dropPdfs } from "./add-pdf";
import { useBankGate } from "@/lib/question-bank";
import { setOpenedModule, useModulePage } from "@/lib/store";
import { QuestionBank } from "./question-bank";
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { useDocuments } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { updatePdfPane, usePdfPane, useWorksheetOpen } from "@/lib/pdf-pane";
import { acceptsPdfShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import { registerCommand } from "@/lib/commands";
import { PdfFileList } from "./pdf-file-list";
import { ResizablePdfPane } from "./resizable-pdf-pane";
import { DocumentViewer } from "./document-viewer";
import { PdfQuoteNavigation } from "@/lib/pdf-quote-navigation";
import { PdfQuoteControls } from "./pdf-quote-controls";
import { ToolButton } from "./ui/tool-button";

export function NoteWithPdfs({ moduleId, children, showModulePage = true }: { moduleId: string; children: ReactNode; showModulePage?: boolean }) {
  const bankEnabled = useBankGate();
  const modulePage = useModulePage(moduleId);
  useEffect(() => { setOpenedModule(moduleId); }, [moduleId]);
  const { data: docs = [] } = useDocuments();
  const pane = usePdfPane(moduleId);
  const showingQuestions = bankEnabled && (!showModulePage || modulePage === "questions");
  const worksheetOpen = useWorksheetOpen(moduleId);
  const root = useRef<HTMLDivElement>(null);
  const setPaneWidth = useCallback((width: number) => updatePdfPane(moduleId, { width }), [moduleId]);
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
  useEffect(() => {
    if (worksheetOpen) return;
    return registerCommand({ id: "pdf.toggle-pane", title: "Toggle files panel", keywords: ["pdf"],
      run: () => updatePdfPane(moduleId, { open: !pane.open }) });
  }, [moduleId, pane.open, worksheetOpen]);
  useEffect(() => {
    if (worksheetOpen) return;
    const toggle = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, action("pdf.toggle-pane").keys) || !acceptsPdfShortcut(event, [root.current])) return;
      event.preventDefault(); event.stopPropagation();
      updatePdfPane(moduleId, { open: !pane.open });
    };
    window.addEventListener("keydown", toggle, true);
    return () => window.removeEventListener("keydown", toggle, true);
  }, [moduleId, pane.open, worksheetOpen]);
  return <div ref={root} onDragOverCapture={event => { if (Array.from(event.dataTransfer.items).some(item => item.kind === "file" && /pdf|word|officedocument|msword/.test(item.type))) event.preventDefault(); }} onDropCapture={event => {
    const files = Array.from(event.dataTransfer.files).filter(file => acceptsDocument(file.name));
    if (!files.length) return;
    event.preventDefault(); event.stopPropagation(); dropPdfs(files, moduleId);
  }} data-pdf-note={moduleId} className="relative flex h-full min-h-0 flex-col"><PdfQuoteNavigation moduleId={moduleId} /><PdfQuoteControls moduleId={moduleId} /><div className="note-with-pdfs flex min-h-0 min-w-0 flex-1">
    <div className="app-scroll-container min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-8">{showModulePage && bankEnabled && modulePage === "questions" ? <QuestionBank moduleId={moduleId} headerToolbar onOpenSource={documentId => updatePdfPane(moduleId, { open: true, active: documentId })} /> : children}</div>
    {open && <ResizablePdfPane width={pane.width} onWidthChange={setPaneWidth} label="Files" paneRef={aside}>
      {active ? <div className="min-h-0 flex-1"><DocumentViewer key={active.id} doc={active} notePane={!showingQuestions} paneModuleId={moduleId}
        leading={<>
          <ToolButton label="All files" onClick={() => updatePdfPane(moduleId, { active: null })}><ChevronLeft /></ToolButton>
          <span className="min-w-0 truncate text-sm">{documentName(active.name)}</span>
        </>} /></div> : <PdfFileList moduleId={moduleId} originPane={{ moduleId, modulePage: showingQuestions ? "questions" : "notes" }} />}
    </ResizablePdfPane>}
  </div></div>;
}
