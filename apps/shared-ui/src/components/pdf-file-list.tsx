import { FilePlus } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { isNativeHost, isTauri } from "@/lib/backend";
import { openPdfPane } from "@/lib/pdf-pane";
import { pickPdfs } from "./add-pdf";
import { FileBrowser } from "./file-browser";
import { ToolButton } from "./ui/tool-button";

export function PdfFileList({ moduleId, hideHeader = false }: { moduleId: string; hideHeader?: boolean }) {
  const navigate = useNavigate();
  const canAdd = isTauri() || isNativeHost();
  return <FileBrowser key={moduleId} moduleId={moduleId} compact
    onOpen={doc => openPdfPane(moduleId, doc.id)}
    alternateOpen={{ label: "Open full screen", run: doc =>
      void navigate({ to: "/files/$documentId", params: { documentId: doc.id } }) }}
    listClassName="min-h-0 flex-1 select-auto overflow-y-auto overscroll-contain"
    renderActions={newFolderButton => !hideHeader && <div className="flex h-9 shrink-0 items-center gap-1 bg-background px-1.5">
      <div className="min-w-0 flex-1">
        <Link to="/files" search={{ module: moduleId }} className="block w-fit max-w-full truncate rounded-md px-1.5 py-1 text-sm font-medium hover:bg-accent hover:text-accent-foreground">Files</Link>
      </div>
      {newFolderButton}
      {canAdd && <ToolButton label="Add PDF" onClick={() => pickPdfs(moduleId)}><FilePlus /></ToolButton>}
    </div>} />;
}
