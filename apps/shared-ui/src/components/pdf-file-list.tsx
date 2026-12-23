import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "@tanstack/react-router";
import type { DocumentRecord } from "@/lib/documents";
import type { PdfPaneOrigin } from "@/lib/pdf-destinations";
import { openPdfPane } from "@/lib/pdf-pane";
import { FileCreateMenu } from "./file-create-menu";
import { FileBrowser } from "./file-browser";

type PdfFileListProps = {
  moduleId: string;
  hideHeader?: boolean;
  headerActions?: ReactNode;
  canCreate?: boolean;
  originPane?: PdfPaneOrigin;
  onOpen?: (doc: DocumentRecord) => void;
  excludeDocumentId?: string;
  /** Under tabs: the list has no title row, and its actions go here, when given. */
  actionsSlot?: HTMLElement | null;
};

export function PdfFileList({ moduleId, hideHeader = false, headerActions, canCreate = true, originPane, onOpen, excludeDocumentId, actionsSlot }: PdfFileListProps) {
  const navigate = useNavigate();
  const open = onOpen ?? ((doc: DocumentRecord) => openPdfPane(moduleId, doc.id));
  return <FileBrowser key={moduleId} moduleId={moduleId} compact canCreate={canCreate} excludeDocumentId={excludeDocumentId}
    onOpen={open}
    alternateOpen={{ label: "Open full screen", run: doc =>
      void navigate({ to: "/files/$documentId", params: { documentId: doc.id }, search: { originPane } }) }}
    listClassName="min-h-0 flex-1 select-auto overflow-y-auto overscroll-contain"
    renderActions={newFolderButton => {
      if (hideHeader) return null;
      const actions = <>
        {headerActions}
        {canCreate && newFolderButton}
        {canCreate && <FileCreateMenu moduleId={moduleId} onWordCreated={open} />}
      </>;
      if (actionsSlot !== undefined) return actionsSlot && createPortal(actions, actionsSlot);
      return <div className="flex h-9 shrink-0 items-center gap-1 bg-background px-1.5">
        <div className="min-w-0 flex-1">
          <Link to="/files" search={{ module: moduleId }} className="block w-fit max-w-full truncate rounded-md px-1.5 py-1 text-sm font-medium hover:bg-accent hover:text-accent-foreground">Files</Link>
        </div>
        {actions}
      </div>;
    }} />;
}
