import { FilePlus } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { isNativeHost, isTauri } from "@/lib/backend";
import type { DocumentRecord } from "@/lib/documents";
import type { PdfPaneOrigin } from "@/lib/pdf-destinations";
import { openPdfPane } from "@/lib/pdf-pane";
import { pickPdfs } from "./add-pdf";
import { FileBrowser } from "./file-browser";
import { ToolButton } from "./ui/tool-button";

type PdfFileListProps = {
  moduleId: string;
  hideHeader?: boolean;
  headerActions?: ReactNode;
  canCreate?: boolean;
  originPane?: PdfPaneOrigin;
  onOpen?: (doc: DocumentRecord) => void;
};

export function PdfFileList({ moduleId, hideHeader = false, headerActions, canCreate = true, originPane, onOpen }: PdfFileListProps) {
  const navigate = useNavigate();
  const canAdd = isTauri() || isNativeHost();
  return <FileBrowser key={moduleId} moduleId={moduleId} compact canCreate={canCreate}
    onOpen={onOpen ?? (doc => openPdfPane(moduleId, doc.id))}
    alternateOpen={{ label: "Open full screen", run: doc =>
      void navigate({ to: "/files/$documentId", params: { documentId: doc.id }, search: { originPane } }) }}
    listClassName="min-h-0 flex-1 select-auto overflow-y-auto overscroll-contain"
    renderActions={newFolderButton => !hideHeader && <div className="flex h-9 shrink-0 items-center gap-1 bg-background px-1.5">
      <div className="min-w-0 flex-1">
        <Link to="/files" search={{ module: moduleId }} className="block w-fit max-w-full truncate rounded-md px-1.5 py-1 text-sm font-medium hover:bg-accent hover:text-accent-foreground">Files</Link>
      </div>
      {headerActions}
      {canCreate && newFolderButton}
      {canCreate && canAdd && <ToolButton label="Add PDF" onClick={() => pickPdfs(moduleId)}><FilePlus /></ToolButton>}
    </div>} />;
}
