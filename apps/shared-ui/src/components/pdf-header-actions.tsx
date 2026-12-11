import { MentionedIn } from "./mentions";
import { useMatchRoute, useRouterState } from "@tanstack/react-router";
import { FilePlus, FileCode2, Upload, PanelRight } from "lucide-react";
import { action, formatKeys } from "@/lib/shortcuts";
import { updatePdfPane, usePdfPane, useWorksheetOpen } from "@/lib/pdf-pane";
import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { isTauri } from "@/lib/backend";
import { newDocument, pickPdfs } from "./add-pdf";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ToolButton } from "./ui/tool-button";

export const FILES_ACTIONS_ID = "files-actions";
export const PDF_TOOLBAR_ID = "pdf-toolbar";

export function PdfHeaderActions() {
  const matchRoute = useMatchRoute();
  const files = matchRoute({ to: "/files" });
  const reader = matchRoute({ to: "/files/$documentId" });
  const scope = useRouterState({ select: state => (state.location.search as { module?: unknown }).module });
  return <>
    {reader && <MentionedIn target={{ kind: "file", id: reader.documentId, nodeId: null, locator: null }} />}
    <div id={PDF_TOOLBAR_ID} data-pdf-ios={IS_IOS || undefined} data-pdf-ipad={IS_IPAD || undefined} className={reader ? "flex items-center gap-1" : "hidden"} />
    {/* Keep the portal target mounted when the Files route enters. */}
    <div className={files && !reader ? "flex items-center gap-1" : "hidden"}>
      <div id={FILES_ACTIONS_ID} className="contents" />
      {files && !reader && <>
        <DropdownMenu><DropdownMenuTrigger render={<ToolButton label="New document" />}><FilePlus /></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem onClick={() => newDocument(typeof scope === "string" ? scope : undefined)}>Word document</DropdownMenuItem><DropdownMenuItem onClick={() => newDocument(typeof scope === "string" ? scope : undefined, "pptx")}>PowerPoint presentation</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        <ToolButton label="New LaTeX document" onClick={() => newDocument(typeof scope === "string" ? scope : undefined, "latex")}><FileCode2 /></ToolButton>
        {isTauri() && <ToolButton label="Add file" onClick={() => pickPdfs(typeof scope === "string" ? scope : undefined)}><Upload /></ToolButton>}
      </>}
    </div>
  </>;
}

// Right of Review on a note: opens the panel with the module's files.
export function FilesPanelButton() {
  const matchRoute = useMatchRoute();
  const questions = !!matchRoute({ to: "/questions" });
  const scope = useRouterState({ select: state => (state.location.search as { module?: string }).module });
  const isPage = questions || !!matchRoute({ to: "/settings" }) || !!matchRoute({ to: "/review" }) || !!matchRoute({ to: "/files", fuzzy: true });
  const note = isPage ? false : matchRoute({ to: "/$moduleId" });
  if (questions && scope) return <PanelToggle moduleId={scope} />;
  return note ? <PanelToggle moduleId={note.moduleId} /> : null;
}

function PanelToggle({ moduleId }: { moduleId: string }) {
  const pane = usePdfPane(moduleId);
  const worksheet = useWorksheetOpen(moduleId);
  if (worksheet) return null;
  return <ToolButton hint={formatKeys(action("pdf.toggle-pane").keys)} label={pane.open ? "Hide files" : "Show files"} pressed={pane.open}
    onClick={() => updatePdfPane(moduleId, { open: !pane.open })}><PanelRight /></ToolButton>;
}
