import { hideChat } from "@/lib/agent/settings";
import { toggleTab, useRegisterSide } from "@/lib/side-panel";
import { SidePanelTabs, useSideTabbed } from "./side-panel-tabs";
import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { ChevronLeft, FileImage, FileText, PanelRight, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ActiveEditorProvider, useActiveEditor } from "@/lib/active-editor-context";
import { isNativeHost } from "@/lib/backend";
import { registerCommand } from "@/lib/commands";
import { readNoteContent } from "@/lib/content";
import type { DocumentRecord } from "@/lib/documents";
import { useModules } from "@/lib/modules";
import { worksheetPdfRequest } from "@/lib/pdf-pane";
import { documentName, parsePdfPane } from "@/lib/pdf-state";
import { acceptsPanelShortcut, action, formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { useSyncedImageUrl } from "@/lib/synced-image";
import { useDocuments } from "@/lib/use-documents";
import { FileBreadcrumbList, NoteSectionBreadcrumbs, useNoteBreadcrumb } from "./file-breadcrumb-parts";
import { ImagePreview } from "./image-preview";
import { MiddleTruncate } from "./middle-truncate";
import { PdfFileList } from "./pdf-file-list";
import { DocumentViewer } from "./document-viewer";
import { ResizablePdfPane } from "./resizable-pdf-pane";
import Tiptap from "./Tiptap";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from "./ui/breadcrumb";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { ToolButton } from "./ui/tool-button";

type ImageSource = { id: string; name: string };
type Target =
  | { kind: "note"; id: string; title: string }
  | { kind: "pdf"; doc: DocumentRecord }
  | { kind: "image"; id: string; title: string; source: ImageSource };

function ImageTile({ id, title, onClick }: { id: string; title: string; onClick: () => void }) {
  const image = useSyncedImageUrl("worksheet-reference-image", id);
  const [failed, setFailed] = useState(false);
  return <Button variant="ghost" className="h-auto min-h-16 min-w-0 flex-col gap-1 p-2" onClick={onClick}>
    {image.data && !failed
      ? <img src={image.data} alt="" className="h-16 w-full object-contain" onError={() => setFailed(true)} />
      : <span className="grid h-16 place-items-center whitespace-normal text-xs text-muted-foreground">
          {failed || image.isError ? "Unavailable" : "Loading…"}
        </span>}
    <span className="max-w-full truncate">{title}</span>
  </Button>;
}

function ReferenceImages({ source, onChoose }: { source: ImageSource; onChoose: (target: Target) => void }) {
  const images = useQuery({
    queryKey: ["worksheet-reference-images", source.id],
    queryFn: async () => {
      const content = await readNoteContent(source.id);
      return content.files.filter(file => file.file_type.startsWith("image/"));
    },
  });
  if (images.error) return <p role="alert" className="p-2 text-sm text-destructive">{images.error.message}</p>;
  if (images.isPending) return <p role="status" className="p-2 text-sm text-muted-foreground">Loading images…</p>;
  if (!images.data.length) return <p className="p-2 text-sm text-muted-foreground">No images in this note</p>;
  return <div className="grid grid-cols-3 gap-1">
    {images.data.map((image, index) => {
      const title = `Image ${index + 1}`;
      return <ImageTile key={image.id} id={image.id} title={title} onClick={() => onChoose({ kind: "image", id: image.id, title, source })} />;
    })}
  </div>;
}

function NativeBesidePicker({ onChoose, onClose }: { onChoose: (target: Target) => void; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<ImageSource | null>(null);
  const { data: modules = [], error: notesError, isPending: loadingNotes } = useModules();
  const { data: documents = [], error: filesError, isPending: loadingFiles } = useDocuments();
  const query = search.trim().toLowerCase();
  const notes = modules.filter(module => (module.name || "Untitled note").toLowerCase().includes(query));
  const pdfs = documents.filter(doc => doc.kind === "pdf" && `${documentName(doc.name)} ${doc.moduleName}`.toLowerCase().includes(query));

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] gap-2 overflow-y-auto overscroll-contain sm:max-w-md">
      <DialogTitle className="line-clamp-2 pr-8 [overflow-wrap:anywhere]">{source ? `Images in ${source.name}` : "Open beside"}</DialogTitle>
      {source ? <>
        <Button variant="ghost" className="min-h-11 w-fit" onClick={() => setSource(null)}><ChevronLeft /> Back</Button>
        <div className="max-h-[50dvh] overflow-auto"><ReferenceImages source={source} onChoose={onChoose} /></div>
      </> : <>
        <Input aria-label="Search notes and files" placeholder="Search notes and files" value={search} onChange={event => setSearch(event.target.value)} />
        <div className="max-h-[50dvh] overflow-auto overscroll-contain">
          {(notesError || filesError) && <p role="alert" className="p-2 text-sm text-destructive [overflow-wrap:anywhere]">{(notesError ?? filesError)?.message}</p>}
          {(loadingNotes || loadingFiles) && <p role="status" className="p-2 text-sm text-muted-foreground">Loading notes and files…</p>}
          {notes.map(module => {
            const title = module.name || "Untitled note";
            return <div key={module.id} className="flex items-center gap-1">
              <Button variant="ghost" className="min-h-11 min-w-0 flex-1 justify-start" onClick={() => onChoose({ kind: "note", id: module.id, title })}><FileText /><span className="truncate">{title}</span></Button>
              <ToolButton label={`Browse images in ${title}`} className="size-11 shrink-0" onClick={() => setSource({ id: module.id, name: title })}><FileImage /></ToolButton>
            </div>;
          })}
          {pdfs.map(doc => <Button key={doc.id} variant="ghost" className="min-h-11 w-full justify-start" onClick={() => onChoose({ kind: "pdf", doc })}>
            <FileText /><span className="truncate">{documentName(doc.name)}</span><span className="ml-auto truncate text-xs text-muted-foreground">{doc.moduleName}</span>
          </Button>)}
          {!notes.length && !pdfs.length && !(loadingNotes || loadingFiles || notesError || filesError) && <p className="p-2 text-sm text-muted-foreground">No matching notes or files</p>}
        </div>
      </>}
    </DialogContent>
  </Dialog>;
}

function BesideImage({ id, title }: { id: string; title: string }) {
  const image = useSyncedImageUrl("worksheet-reference-image", id);
  const [failed, setFailed] = useState(false);
  if (image.isPending || image.isFetching) return <p role="status" className="p-4 text-sm text-muted-foreground">Loading image…</p>;
  if (image.isError || failed) return <div role="alert" className="flex flex-wrap items-center gap-2 p-4 text-sm text-destructive">
    Image unavailable on this device.
    <Button variant="ghost" className="min-h-11" onClick={() => { setFailed(false); void image.refetch(); }}>Retry</Button>
  </div>;
  return <div className="h-full" onErrorCapture={() => setFailed(true)}><ImagePreview src={image.data} alt={title} /></div>;
}

type BesideProps = { moduleId: string; attemptId: string; toolbar: HTMLElement | null; children: ReactNode };
type ReferenceView = { kind: "files" } | { kind: "note" } | { kind: "pdf"; documentId: string };

function ReferenceBack({ label, title, onBack }: { label: string; title: string; onBack: () => void }) {
  return <>
    <ToolButton label={label} onClick={onBack}><ChevronLeft /></ToolButton>
    <span className="min-w-0 truncate text-sm" title={title}>{title}</span>
  </>;
}

function WorksheetReferenceNote({ moduleId, title, onBack }: { moduleId: string; title: string; onBack: () => void }) {
  const { activeEditor } = useActiveEditor();
  const editor = activeEditor?.moduleId === moduleId ? activeEditor.editor : null;
  const { sectionPath, onWholeNote } = useNoteBreadcrumb(editor);

  return <>
    <div className="flex h-9 shrink-0 items-center gap-1 bg-background px-1.5">
      <ToolButton label="All files" className="shrink-0" onClick={onBack}><ChevronLeft /></ToolButton>
      <Breadcrumb aria-label="Reference note breadcrumb" className="min-w-0">
        <FileBreadcrumbList>
          <BreadcrumbItem><MiddleTruncate text={title} /></BreadcrumbItem>
          <BreadcrumbSeparator>/</BreadcrumbSeparator>
          <BreadcrumbItem className="shrink-0">
            {sectionPath.length > 0 ? (
              <BreadcrumbLink render={<button type="button" onClick={onWholeNote}>Notes</button>} />
            ) : (
              <BreadcrumbPage>Notes</BreadcrumbPage>
            )}
          </BreadcrumbItem>
          <NoteSectionBreadcrumbs editor={editor} sectionPath={sectionPath} moduleName={title} />
        </FileBreadcrumbList>
      </Breadcrumb>
    </div>
    <div className="app-scroll-container min-h-0 flex-1 overflow-auto overscroll-contain" aria-label={title}>
      <Tiptap key={moduleId} moduleId={moduleId} beside />
    </div>
  </>;
}

function WorksheetReferenceView({ moduleId, view, onChoose, actionsSlot }: { moduleId: string; view: ReferenceView; onChoose: (view: ReferenceView) => void; actionsSlot?: HTMLElement | null }) {
  const { data: docs = [] } = useDocuments();
  const { data: modules = [] } = useModules();
  const showFiles = () => onChoose({ kind: "files" });
  const active = view.kind === "pdf" ? docs.find(doc => doc.id === view.documentId && doc.moduleId === moduleId) : undefined;
  if (active) return <div className="min-h-0 flex-1">
    <ActiveEditorProvider><DocumentViewer key={active.id} doc={active} worksheetReference
      leading={<ReferenceBack label="All files" title={documentName(active.name)} onBack={showFiles} />} /></ActiveEditorProvider>
  </div>;
  if (view.kind !== "note") return <PdfFileList moduleId={moduleId} canCreate={false} actionsSlot={actionsSlot}
    onOpen={doc => onChoose({ kind: "pdf", documentId: doc.id })}
    headerActions={<Button variant="ghost" size="sm" onClick={() => onChoose({ kind: "note" })}>Notes</Button>} />;
  const title = modules.find(module => module.id === moduleId)?.name || "Untitled note";
  return <ActiveEditorProvider>
    <WorksheetReferenceNote moduleId={moduleId} title={title} onBack={showFiles} />
  </ActiveEditorProvider>;
}

function DesktopWorksheetBeside({ moduleId, attemptId, toolbar, children }: BesideProps) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(() => parsePdfPane(null).width);
  const tabbed = useSideTabbed();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [view, setView] = useState<ReferenceView>({ kind: "files" });
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  const scroll = useRef<number | null>(null);
  const outerScroll = useCallback(() => root.current?.parentElement?.closest<HTMLElement>(".app-scroll-container"), []);
  const pdfRequest = useSelector(worksheetPdfRequest, request =>
    request?.moduleId === moduleId && request.attemptId === attemptId ? request : null);
  const show = useCallback(() => {
    if (!open) scroll.current = outerScroll()?.scrollTop ?? 0;
    hideChat();
    setOpen(true);
  }, [open, outerScroll]);
  const close = useCallback(() => {
    scroll.current = main.current?.scrollTop ?? 0;
    setOpen(false);
  }, []);
  useRegisterSide({ page: `worksheet:${attemptId}`, tabs: ["files"], view: "files", open, width, show, close, setWidth });
  const toggle = useCallback(() => toggleTab("files"), []);
  useLayoutEffect(() => {
    const scroller = open ? main.current : outerScroll();
    if (scroll.current !== null && scroller) scroller.scrollTop = scroll.current;
    scroll.current = null;
  }, [open, outerScroll]);
  useLayoutEffect(() => {
    if (!pdfRequest || worksheetPdfRequest.state !== pdfRequest) return;
    if (!open) scroll.current = outerScroll()?.scrollTop ?? 0;
    setView({ kind: "pdf", documentId: pdfRequest.documentId });
    hideChat();
    setOpen(true);
    worksheetPdfRequest.setState(() => null);
  }, [pdfRequest, open, outerScroll]);

  const shortcut = action("pdf.toggle-pane");
  useEffect(() => registerCommand({
    id: "worksheet.open-beside", title: "Show or hide files", shortcut: formatKeys(shortcut.keys),
    keywords: ["open", "beside", "worksheet", "note", "file", "pdf", "image"], run: toggle,
  }), [shortcut.keys, toggle]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, shortcut.keys) || !acceptsPanelShortcut(event, [root.current, toolbar], true)) return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [shortcut.keys, toggle, toolbar]);

  return <div ref={root} className="worksheet-beside" data-desktop-pane data-split={open || undefined}>
    <div ref={main} className={open ? "worksheet-beside-main app-scroll-container flex-1" : undefined}>
      {children}
    </div>
    {open && <ResizablePdfPane width={width} onWidthChange={setWidth} label="Files" paneRef={aside} panel>
      <SidePanelTabs tab="page" controls={tabbed ? <div ref={setActions} className="contents" /> : undefined} />
      <WorksheetReferenceView moduleId={moduleId} view={view} onChoose={setView} actionsSlot={tabbed ? actions : undefined} />
    </ResizablePdfPane>}
  </div>;
}

export function WorksheetBeside(props: BesideProps) {
  return IS_IOS || isNativeHost() ? <NativeWorksheetBeside {...props} /> : <DesktopWorksheetBeside {...props} />;
}

const clampShare = (share: number) => Math.min(65, Math.max(35, share));

// iPad shows the same Files side pane as desktop. iPhone picks one thing to open.
function NativeWorksheetBeside({ moduleId, toolbar, children }: BesideProps) {
  const [files, setFiles] = useState(false);
  const [view, setView] = useState<ReferenceView>({ kind: "files" });
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [picker, setPicker] = useState(false);
  const [share, setShare] = useState(45);
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const divider = useRef<HTMLDivElement>(null);
  const scroll = useRef<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = files || target !== null;
  const outerScroll = () => root.current?.parentElement?.closest<HTMLElement>(".app-scroll-container");
  useLayoutEffect(() => {
    const scroller = open ? main.current : outerScroll();
    if (scroll.current !== null && scroller) scroller.scrollTop = scroll.current;
    scroll.current = null;
  }, [open]);

  useLayoutEffect(() => {
    const element = divider.current;
    if (!open || !element) return;
    const updateOrientation = () => {
      element.setAttribute("aria-orientation", element.offsetWidth > element.offsetHeight ? "horizontal" : "vertical");
    };
    updateOrientation();
    const observer = new ResizeObserver(updateOrientation);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  const openTarget = (next: Target) => {
    if (!open) scroll.current = outerScroll()?.scrollTop ?? 0;
    setTarget(next);
    setPicker(false);
  };
  const close = () => {
    scroll.current = main.current?.scrollTop ?? 0;
    setTarget(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const openBeside = () => {
    if (!IS_IPAD) return setPicker(true);
    scroll.current = (open ? main.current : outerScroll())?.scrollTop ?? 0;
    setFiles(!files);
  };
  useEffect(() => {
    if (isNativeHost()) {
      window.addEventListener("worksheet-open-beside", openBeside);
      return () => window.removeEventListener("worksheet-open-beside", openBeside);
    }
    return registerCommand({ id: "worksheet.open-beside", title: IS_IPAD ? "Show or hide files" : "Open beside", keywords: ["open", "beside", "worksheet", "note", "file", "pdf", "image"], run: openBeside });
  }, [files]);

  const openLabel = !IS_IPAD ? "Open beside" : files ? "Hide files" : "Show files";
  const openButton = <ToolButton ref={trigger} label={openLabel} onClick={openBeside} className="worksheet-beside-open shrink-0 text-foreground"><PanelRight /></ToolButton>;
  const closeButton = <ToolButton label="Close side pane" onClick={close} className="worksheet-beside-close shrink-0 text-foreground"><X /></ToolButton>;
  const resize = useRef<{ id: number; width: number; height: number; x: number; y: number; stacked: boolean; share: number } | null>(null);
  const title = target?.kind === "pdf" ? documentName(target.doc.name) : target?.title;

  const compactPdfHeader = IS_IPAD && target?.kind === "pdf";
  const paneTitle = <span className="min-w-0 truncate pl-1 text-sm font-medium" title={title}>{title}</span>;

  return <div ref={root} className="worksheet-beside" data-split={open || undefined} style={{ "--beside-share": `${share}%` } as CSSProperties}>
    {toolbar && createPortal(openButton, toolbar)}
    <div ref={main} className={open ? "worksheet-beside-main app-scroll-container" : undefined}>
      {!toolbar && <div className="worksheet-beside-fallback mx-auto flex max-w-3xl justify-end">{openButton}</div>}
      {children}
    </div>
    {open && <>
      <div ref={divider} role="separator" tabIndex={0} aria-label="Resize side pane" aria-valuenow={share} aria-valuemin={35} aria-valuemax={65} className="worksheet-beside-divider"
        onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          setShare(value => clampShare(value + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? 5 : -5)));
        }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || !root.current) return;
          event.preventDefault();
          const { width, height } = root.current.getBoundingClientRect();
          const divider = event.currentTarget.getBoundingClientRect();
          event.currentTarget.setPointerCapture(event.pointerId);
          resize.current = { id: event.pointerId, width, height, x: event.clientX, y: event.clientY, stacked: divider.width > divider.height, share };
        }}
        onPointerMove={event => {
          const drag = resize.current;
          if (!drag || drag.id !== event.pointerId) return;
          const delta = drag.stacked ? (drag.y - event.clientY) / drag.height : (drag.x - event.clientX) / drag.width;
          setShare(clampShare(drag.share + 100 * delta));
        }}
        onLostPointerCapture={() => { resize.current = null; }}
      />
      <aside aria-label="Worksheet side pane" className="worksheet-beside-content">
        {!target ? <>
          {view.kind === "files" && <div className="flex min-h-9 shrink-0 items-center gap-1 px-2">
            <span className="min-w-0 flex-1 truncate pl-1 text-sm font-medium">Files</span>
            <div ref={setActions} className="contents" />
          </div>}
          <WorksheetReferenceView moduleId={moduleId} view={view} onChoose={setView} actionsSlot={actions} />
        </> : <>
        {!compactPdfHeader && <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 px-2">
          {paneTitle}{closeButton}
        </div>}
        {target.kind === "pdf" ? <div className="min-h-0 flex-1">
          <ActiveEditorProvider><DocumentViewer key={target.doc.id} doc={target.doc} worksheetReference
            leading={compactPdfHeader ? paneTitle : undefined} trailing={compactPdfHeader ? closeButton : undefined} /></ActiveEditorProvider>
        </div> : target.kind === "note" ? <div className="app-scroll-container min-h-0 flex-1 overflow-auto overscroll-contain" aria-label={title}>
          <ActiveEditorProvider><Tiptap key={target.id} moduleId={target.id} beside /></ActiveEditorProvider>
        </div> : <div className="min-h-0 flex-1"><BesideImage key={target.id} id={target.id} title={target.title} /></div>}
        </>}
      </aside>
    </>}
    {picker && <NativeBesidePicker onChoose={openTarget} onClose={() => setPicker(false)} />}
  </div>;
}
