// The note or another file beside a full-page file.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, NotebookText, PanelRight } from "lucide-react";
import { agentPanel, useChatShowing } from "@/lib/agent/settings";
import { registerCommand } from "@/lib/commands";
import type { DocumentRecord } from "@/lib/documents";
import { HAS_FILE_SIDE, readFileSide, updateFileSide, useFileSide, type FileSide, type FileSideView } from "@/lib/file-side";
import { useModules } from "@/lib/modules";
import { PdfQuoteNavigation } from "@/lib/pdf-quote-navigation";
import { documentName } from "@/lib/pdf-state";
import { acceptsPdfShortcut, action, formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { useDocuments } from "@/lib/use-documents";
import { DocumentViewer } from "./document-viewer";
import { FileBrowser } from "./file-browser";
import { PdfFileList } from "./pdf-file-list";
import { PdfQuoteControls } from "./pdf-quote-controls";
import { ResizablePdfPane } from "./resizable-pdf-pane";
import Tiptap from "./Tiptap";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ToolButton } from "./ui/tool-button";

const noteName = (name: string | undefined) => name || "Untitled note";

function SideNote({ doc, side }: { doc: DocumentRecord; side: FileSide }) {
  const { data: modules = [], isPending } = useModules();
  const choose = (noteModuleId: string) => updateFileSide(doc.id, { noteModuleId });
  const wanted = side.noteModuleId ?? doc.moduleId ?? undefined;
  const module = modules.find(module => module.id === wanted);
  if (!module) {
    if (isPending) return null;
    // A file of no module, or a note deleted since: pick one.
    return <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2" aria-label="Choose a note">
      <h2 className="px-2 py-1 text-sm font-medium">Choose a note</h2>
      {modules.map(module => <Button key={module.id} variant="ghost" className="shrink-0 justify-start" onClick={() => choose(module.id)}>
        <NotebookText /><span className="truncate">{noteName(module.name)}</span>
      </Button>)}
      {!modules.length && <p className="px-2 text-sm text-muted-foreground">No modules yet.</p>}
    </div>;
  }
  // Quotes from this file's module can be placed straight into this note.
  const takesQuotes = module.id === doc.moduleId;
  return <div data-pdf-note={module.id} className="relative flex min-h-0 flex-1 flex-col">
    {takesQuotes && <><PdfQuoteNavigation moduleId={module.id} /><PdfQuoteControls moduleId={module.id} /></>}
    <div className="flex h-9 shrink-0 items-center bg-background px-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="min-w-0 shrink gap-1" aria-label={`Note: ${noteName(module.name)}. Show another note`} />}>
          <span className="truncate">{noteName(module.name)}</span><ChevronDown className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-auto min-w-48 overflow-y-auto">
          <DropdownMenuRadioGroup value={module.id} onValueChange={value => choose(String(value))}>
            {modules.map(item => <DropdownMenuRadioItem key={item.id} value={item.id} closeOnClick>{noteName(item.name)}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div className="app-scroll-container min-h-0 flex-1 overflow-y-auto overscroll-contain py-4 pr-8 pl-4" aria-label={noteName(module.name)}>
      <Tiptap key={module.id} moduleId={module.id} beside />
    </div>
  </div>;
}

function SideFiles({ doc, side }: { doc: DocumentRecord; side: FileSide }) {
  const { data: documents = [] } = useDocuments();
  // The main file is never its own companion.
  const file = documents.find(item => item.id === side.fileId && item.id !== doc.id);
  const open = (file: DocumentRecord) => updateFileSide(doc.id, { fileId: file.id });
  if (file) return <div className="min-h-0 flex-1">
    <DocumentViewer key={file.id} doc={file} leading={<>
      <ToolButton label="All files" onClick={() => updateFileSide(doc.id, { fileId: undefined })}><ChevronLeft /></ToolButton>
      <span className="min-w-0 truncate text-sm">{documentName(file.name)}</span>
    </>} />
  </div>;
  if (doc.moduleId) return <PdfFileList moduleId={doc.moduleId} excludeDocumentId={doc.id} onOpen={open} />;
  return <FileBrowser excludeDocumentId={doc.id} compact canCreate={false} onOpen={open}
    listClassName="min-h-0 flex-1 select-auto overflow-y-auto overscroll-contain" />;
}

/** Hidden views stay laid out, so their scroll and tools are as they were. */
function View({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <div inert={!shown} className={shown ? "flex min-h-0 flex-1 flex-col" : "pointer-events-none invisible absolute inset-0 flex flex-col"}>{children}</div>;
}

function Panel({ doc, side }: { doc: DocumentRecord; side: FileSide }) {
  const [visited, setVisited] = useState<FileSideView[]>([side.view]);
  if (!visited.includes(side.view)) setVisited([...visited, side.view]);
  return <div className="relative flex min-h-0 flex-1 flex-col">
    {visited.includes("note") && <View shown={side.view === "note"}><SideNote doc={doc} side={side} /></View>}
    {visited.includes("files") && <View shown={side.view === "files"}><SideFiles doc={doc} side={side} /></View>}
  </div>;
}

export function FileWithSide({ doc, children }: { doc: DocumentRecord; children: (quoteInNote: false | undefined) => ReactNode }) {
  const side = useFileSide(doc.id);
  const chat = useChatShowing();
  const root = useRef<HTMLDivElement>(null);
  const shown = side.open && !chat;
  const toggleFiles = useCallback(() => updateFileSide(doc.id, shown && side.view === "files" ? { open: false } : { open: true, view: "files" }), [doc.id, shown, side.view]);
  // Closing the side panel closes this too, not only the chat over it.
  useEffect(() => {
    let closed = agentPanel.state.closed;
    const subscription = agentPanel.subscribe(() => {
      if (agentPanel.state.closed === closed) return;
      closed = agentPanel.state.closed;
      if (readFileSide(doc.id).open) updateFileSide(doc.id, { open: false });
    });
    return () => subscription.unsubscribe();
  }, [doc.id]);
  useEffect(() => {
    if (!HAS_FILE_SIDE) return;
    const toggle = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, action("pdf.toggle-pane").keys) || !acceptsPdfShortcut(event, [root.current, document.getElementById("pdf-toolbar")])) return;
      event.preventDefault(); event.stopPropagation(); toggleFiles();
    };
    window.addEventListener("keydown", toggle, true);
    const unregister = registerCommand({ id: "pdf.toggle-pane", title: "Toggle files panel", keywords: ["pdf"], run: toggleFiles });
    return () => { window.removeEventListener("keydown", toggle, true); unregister(); };
  }, [toggleFiles]);
  if (!HAS_FILE_SIDE) return <>{children(undefined)}</>;
  const quoting = shown && side.view === "note" && (side.noteModuleId ?? doc.moduleId) === doc.moduleId && !!doc.moduleId;
  return <div ref={root} className="relative flex h-full min-h-0">
    <div className="min-w-0 flex-1">{children(quoting ? false : undefined)}</div>
    {side.open && <ResizablePdfPane width={side.width} onWidthChange={width => updateFileSide(doc.id, { width })} label="Beside the file" dividerLabel="Resize side panel">
      <Panel doc={doc} side={side} />
    </ResizablePdfPane>}
  </div>;
}

function Toggle({ documentId, view }: { documentId: string; view: FileSideView }) {
  const side = useFileSide(documentId);
  const chat = useChatShowing();
  const pressed = side.open && !chat && side.view === view;
  const name = view === "note" ? "note" : "files";
  return <ToolButton label={pressed ? `Hide ${name}` : `Show ${name}`} pressed={pressed}
    hint={view === "files" ? formatKeys(action("pdf.toggle-pane").keys) : undefined}
    onClick={() => updateFileSide(documentId, pressed ? { open: false } : { open: true, view })}>
    {view === "note" ? <NotebookText /> : <PanelRight />}
  </ToolButton>;
}

/** The header's Note and Files buttons on the full-page reader. */
export function FileSideButtons() {
  const documentId = useRouterState({ select: state => (state.matches[state.matches.length - 1]?.params as { documentId?: string } | undefined)?.documentId });
  const { data: documents } = useDocuments();
  if (!HAS_FILE_SIDE || !documentId || !documents?.some(doc => doc.id === documentId)) return null;
  return <><Toggle documentId={documentId} view="note" /><Toggle documentId={documentId} view="files" /></>;
}
