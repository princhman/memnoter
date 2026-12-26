import { acceptsDocument } from "@/lib/document-kinds";
import { receiveDocumentDrop } from "./add-pdf";
import { useBankGate } from "@/lib/question-bank";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useChatShowing } from "@/lib/agent/settings";
import { toggleTab, useRegisterSide } from "@/lib/side-panel";
import { SidePanelTabs, useSideTabbed } from "./side-panel-tabs";
import { setModulePage, setOpenedModule, useModulePage } from "@/lib/store";
import { QuestionBank } from "./question-bank";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { useDocuments } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { useUnfiledRecording } from "@/lib/lecture";
import { updatePdfPane, usePdfPane, useWorksheetOpen } from "@/lib/pdf-pane";
import { acceptsPanelShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import { registerCommand } from "@/lib/commands";
import { PdfFileList } from "./pdf-file-list";
import { ResizablePdfPane } from "./resizable-pdf-pane";
import { DocumentViewer } from "./document-viewer";
import { PdfQuoteNavigation } from "@/lib/pdf-quote-navigation";
import { PdfQuoteControls } from "./pdf-quote-controls";
import { ToolButton } from "./ui/tool-button";

export function NoteWithPdfs({ moduleId, children, showModulePage = true }: { moduleId: string; children: ReactNode; showModulePage?: boolean }) {
  const bankEnabled = useBankGate();
  const navigate = useNavigate();
  const openQuoteNote = useCallback(() => {
    setModulePage(moduleId, "notes");
    if (!showModulePage) void navigate({ to: "/$moduleId", params: { moduleId } }).catch(() => toast.error("Could not open the note."));
  }, [moduleId, showModulePage, navigate]);
  const modulePage = useModulePage(moduleId);
  useEffect(() => { setOpenedModule(moduleId); }, [moduleId]);
  const { data: docs = [] } = useDocuments();
  const pane = usePdfPane(moduleId);
  const tabbed = useSideTabbed();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const showingQuestions = bankEnabled && (!showModulePage || modulePage === "questions");
  const worksheetOpen = useWorksheetOpen(moduleId);
  const root = useRef<HTMLDivElement>(null);
  const setPaneWidth = useCallback((width: number) => updatePdfPane(moduleId, { width }), [moduleId]);
  // A remembered file that was since deleted falls back to the list.
  const unfiled = useUnfiledRecording(pane.active, docs);
  const active = docs.find(doc => doc.id === pane.active) ?? unfiled;
  const open = pane.open;
  const chat = useChatShowing();
  const shown = open && !chat;
  const showFiles = useCallback(() => updatePdfPane(moduleId, { open: true }), [moduleId]);
  const closeFiles = useCallback(() => updatePdfPane(moduleId, { open: false }), [moduleId]);
  useRegisterSide(worksheetOpen ? null : { page: `module:${moduleId}`, tabs: ["files"], view: "files",
    open: pane.open, width: pane.width, show: showFiles, close: closeFiles, setWidth: setPaneWidth });
  // The pane's width depends on its container (paneWidth uses %), so publish
  // the measured width for page-level overlays positioned beside it.
  const aside = useRef<HTMLElement>(null);
  // Set before paint on every width change; the observer covers window resizes.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const element = aside.current;
    if (!shown || !element) return;
    const publish = () => root.setProperty("--pdf-pane-width", `${element.getBoundingClientRect().width}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => { observer.disconnect(); root.removeProperty("--pdf-pane-width"); };
  }, [shown, pane.width]);
  useEffect(() => {
    if (worksheetOpen) return;
    return registerCommand({ id: "pdf.toggle-pane", title: "Show or hide files", keywords: ["pdf"], run: () => toggleTab("files") });
  }, [worksheetOpen]);
  useEffect(() => {
    if (worksheetOpen) return;
    const toggle = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, action("pdf.toggle-pane").keys) || !acceptsPanelShortcut(event, [root.current])) return;
      event.preventDefault(); event.stopPropagation();
      toggleTab("files");
    };
    window.addEventListener("keydown", toggle, true);
    return () => window.removeEventListener("keydown", toggle, true);
  }, [worksheetOpen]);
  return <div ref={root} onDragOverCapture={event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  }} onDropCapture={event => {
    // Let the file list and an open LaTeX project handle their own drop targets.
    if (event.target instanceof Element && event.target.closest("[data-file-browser], [data-latex-editor]")) return;
    if (!event.dataTransfer || !Array.from(event.dataTransfer.files).some(file => acceptsDocument(file.name))) return;
    receiveDocumentDrop(event, moduleId);
  }} data-pdf-note={moduleId} className="relative flex h-full min-h-0 flex-col"><PdfQuoteNavigation moduleId={moduleId} /><PdfQuoteControls moduleId={moduleId} onOpenNote={showingQuestions ? openQuoteNote : undefined} /><div className="note-with-pdfs flex min-h-0 min-w-0 flex-1">
    <div key={showingQuestions ? "questions" : "note"} className="app-scroll-container min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-8">{showModulePage && bankEnabled && modulePage === "questions" ? <QuestionBank moduleId={moduleId} headerToolbar onOpenSource={documentId => updatePdfPane(moduleId, { open: true, active: documentId })} /> : children}</div>
    {open && <ResizablePdfPane width={pane.width} onWidthChange={setPaneWidth} label="Files" paneRef={aside} panel>
      <SidePanelTabs tab="page" controls={tabbed ? <div ref={setActions} className="contents" /> : undefined} />
      {active ? <div className="min-h-0 flex-1"><DocumentViewer key={active.id} doc={active} notePane={!showingQuestions} paneModuleId={moduleId}
        leading={<>
          <ToolButton label="All files" onClick={() => updatePdfPane(moduleId, { active: null })}><ChevronLeft /></ToolButton>
          <span className="min-w-0 truncate text-sm">{documentName(active.name)}</span>
        </>} /></div> : <PdfFileList moduleId={moduleId} originPane={{ moduleId, modulePage: showingQuestions ? "questions" : "notes" }} actionsSlot={tabbed ? actions : undefined} />}
    </ResizablePdfPane>}
  </div></div>;
}
