import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { FileBrowser } from "@/components/file-browser";
import { FILES_ACTIONS_ID } from "@/components/pdf-header-actions";
import { openPdfPane } from "@/lib/pdf-pane";

export const Route = createFileRoute("/files/")({
  validateSearch: (search: Record<string, unknown>): { module?: string } => typeof search.module === "string" ? { module: search.module } : {},
  component: Files,
});

function Files() {
  const { module: moduleId } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setToolbar(document.getElementById(FILES_ACTIONS_ID)), []);
  return <FileBrowser moduleId={moduleId}
    onOpen={doc => void navigate({ to: "/files/$documentId", params: { documentId: doc.id } })}
    alternateOpen={{ label: "Open beside note", run: doc => {
      openPdfPane(doc.moduleId, doc.id);
      void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId } });
    } }}
    renderModuleHeading={(scope, title, className) => <Link to="/files" search={{ module: scope }} className={className}>{title}</Link>}
    renderActions={button => toolbar && createPortal(button, toolbar)} />;
}
