import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Maximize2, X } from "lucide-react";
import { FileBrowser } from "@/components/file-browser";
import { FILES_ACTIONS_ID } from "@/components/pdf-header-actions";
import { PdfViewer } from "@/components/pdf-viewer";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { ToolButton } from "@/components/ui/tool-button";
import { windowViewStorage } from "@/lib/backend";
import { IS_MAC } from "@/lib/platform";
import { documentName, parsePdfPane } from "@/lib/pdf-state";
import { action, formatKeys } from "@/lib/shortcuts";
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
  const navigate = Route.useNavigate();
  const { data: docs, isSuccess, isFetching } = useDocuments();
  const previewKey = moduleId ? `files-preview:module:${moduleId}` : "files-preview:all";
  const [activeId, setActiveId] = useState(() => {
    try { return windowViewStorage().getItem(previewKey); }
    catch { return null; }
  });
  const setPreview = useCallback((id: string | null) => {
    setActiveId(id);
    try {
      if (id === null) windowViewStorage().removeItem(previewKey);
      else windowViewStorage().setItem(previewKey, id);
    } catch { /* Storage may be unavailable. */ }
  }, [previewKey]);
  const [paneWidth, setPaneWidth] = useState(() => parsePdfPane(null).width);
  const active = docs?.find(doc => doc.id === activeId && (!moduleId || doc.moduleId === moduleId));
  useEffect(() => {
    if (activeId && isSuccess && !isFetching && !active) setPreview(null);
  }, [activeId, active, isSuccess, isFetching, setPreview]);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setToolbar(document.getElementById(FILES_ACTIONS_ID)), []);
  const openFullscreen = (documentId: string) => void navigate({ to: "/files/$documentId", params: { documentId } });

  const preview = active && <PdfViewer key={active.id} doc={active} filesPreview quoteInNote={!!active.moduleId}
    leading={<>
      <ToolButton label="Close preview" className="shrink-0" onClick={() => setPreview(null)}><X /></ToolButton>
      <span className="min-w-0 truncate text-sm">{documentName(active.name)}</span>
    </>}
    trailing={<ToolButton label="Open full screen" hint={formatKeys(action("pdf.open-fullscreen").keys)}
      onClick={() => openFullscreen(active.id)}><Maximize2 /></ToolButton>} />;

  return <div data-files-view className={IS_MAC
    ? "flex h-full min-h-0 min-w-0"
    : "@container flex h-full min-h-0 min-w-0 flex-col @min-[44rem]:flex-row"}>
    <div className={active && !IS_MAC
      ? "flex min-h-0 min-w-0 basis-1/3 flex-col @min-[44rem]:max-w-sm"
      : "flex min-h-0 min-w-0 flex-1 flex-col"}>
      <FileBrowser moduleId={moduleId} activeDocumentId={active?.id} onOpen={doc => setPreview(doc.id)}
        alternateOpen={{ label: "Open full screen", run: doc => openFullscreen(doc.id) }}
        listClassName="app-scroll-container min-h-0 flex-1 select-auto overflow-y-auto overscroll-contain"
        renderModuleHeading={(scope, title, className) => <Link to="/files" search={{ module: scope }} className={className}>{title}</Link>}
        renderActions={button => toolbar && createPortal(button, toolbar)} />
    </div>
    {preview && (IS_MAC
      ? <ResizablePdfPane width={paneWidth} onWidthChange={setPaneWidth} label="PDF preview">
        <div className="min-h-0 flex-1">{preview}</div>
      </ResizablePdfPane>
      : <aside aria-label="PDF preview" className="min-h-0 min-w-0 flex-1 overflow-hidden">{preview}</aside>)}
  </div>;
}
