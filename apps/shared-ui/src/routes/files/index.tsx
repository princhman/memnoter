import { hideChat, useChatShowing } from "@/lib/agent/settings";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createFileRoute, Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { DocumentViewer } from "@/components/document-viewer";
import { FileBrowser } from "@/components/file-browser";
import { FILES_ACTIONS_ID } from "@/components/pdf-header-actions";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { SidePanelTabs } from "@/components/side-panel-tabs";
import { ToolButton } from "@/components/ui/tool-button";
import { readFilesPreview, writeFilesPreview } from "@/lib/files-preview-state";
import { IS_MAC } from "@/lib/platform";
import { documentName, parsePdfPane } from "@/lib/pdf-state";
import { useRegisterSide } from "@/lib/side-panel";
import { useDocuments } from "@/lib/use-documents";

export const Route = createFileRoute("/files/")({
  validateSearch: (search: Record<string, unknown>): { module?: string } => typeof search.module === "string" ? { module: search.module } : {},
  component: Files,
});

function Files() {
  const { module: moduleId } = Route.useSearch();
  return <FilesView key={moduleId ?? ""} moduleId={moduleId} />;
}

function FilesView({ moduleId }: { moduleId?: string }) {
  const chat = useChatShowing();
  const navigate = Route.useNavigate();
  const { data: docs, isSuccess, isFetching } = useDocuments();
  const [activeId, setActiveId] = useState(() => readFilesPreview(moduleId));
  const setPreview = useCallback((id: string | null) => {
    setActiveId(id);
    writeFilesPreview(moduleId, id);
  }, [moduleId]);
  const [paneWidth, setPaneWidth] = useState(() => parsePdfPane(null).width);
  const active = docs?.find(doc => doc.id === activeId && (!moduleId || doc.moduleId === moduleId));
  useEffect(() => {
    if (activeId && isSuccess && !isFetching && !active) setPreview(null);
  }, [activeId, active, isSuccess, isFetching, setPreview]);
  // The preview is the page's tab in the side panel, beside the chat.
  const [hidden, setHidden] = useState(false);
  const show = useCallback(() => { hideChat(); setHidden(false); }, []);
  const hide = useCallback(() => setHidden(true), []);
  useRegisterSide(active ? { page: "files", tabs: ["preview"], view: "preview", open: !hidden,
    width: paneWidth, show, close: hide, setWidth: setPaneWidth } : null);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setToolbar(document.getElementById(FILES_ACTIONS_ID)), []);
  const openFullscreen = (documentId: string) => void navigate({ to: "/files/$documentId", params: { documentId } });

  const preview = active && <DocumentViewer key={active.id} doc={active} filesPreview quoteInNote={!!active.moduleId}
    leading={<>
      <ToolButton label="Close preview" className="shrink-0" onClick={() => setPreview(null)}><X /></ToolButton>
      <span className="min-w-0 truncate text-sm">{documentName(active.name)}</span>
    </>} />;

  return <div data-files-view className={IS_MAC
    ? "flex h-full min-h-0 min-w-0"
    : "@container flex h-full min-h-0 min-w-0 flex-col @min-[44rem]:flex-row"}>
    <div className={active && !IS_MAC
      ? "flex min-h-0 min-w-0 basis-1/3 flex-col @min-[44rem]:max-w-sm"
      : "flex min-h-0 min-w-0 flex-1 flex-col"}>
      <FileBrowser moduleId={moduleId} activeDocumentId={active?.id} onOpen={doc => { show(); setPreview(doc.id); }}
        onUnassigned={() => {
          if (activeId) writeFilesPreview(undefined, activeId);
          void navigate({ to: "/files", search: {} });
        }}
        alternateOpen={{ label: "Open full screen", run: doc => openFullscreen(doc.id) }}
        listClassName="app-scroll-container min-h-0 flex-1 select-auto overflow-y-auto overscroll-contain"
        renderModuleHeading={(scope, title, className) => <Link to="/files" search={{ module: scope }} title={title} className={className}>{title}</Link>}
        renderActions={button => toolbar && createPortal(button, toolbar)} />
    </div>
    {preview && (IS_MAC
      ? <ResizablePdfPane width={paneWidth} onWidthChange={setPaneWidth} label="File preview" panel hidden={hidden}>
        <SidePanelTabs tab="page" />
        <div className="min-h-0 flex-1">{preview}</div>
      </ResizablePdfPane>
      : <aside aria-label="File preview" className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${chat || hidden ? "hidden" : ""}`}>
        <SidePanelTabs tab="page" />
        <div className="min-h-0 flex-1">{preview}</div>
      </aside>)}
  </div>;
}
