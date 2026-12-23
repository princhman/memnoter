import { MentionedIn } from "./mentions";
import { useMatchRoute, useRouterState } from "@tanstack/react-router";
import { PanelRight } from "lucide-react";
import { action, formatKeys } from "@/lib/shortcuts";
import { updatePdfPane, usePdfPane, useWorksheetOpen } from "@/lib/pdf-pane";
import { useChatShowing } from "@/lib/agent/settings";
import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { FileCreateMenu } from "./file-create-menu";
import { FileSideButtons } from "./file-side";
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
      {files && !reader && <FileCreateMenu moduleId={typeof scope === "string" ? scope : undefined} />}
    </div>
  </>;
}

// Right of Review on a note: opens the panel with the module's files.
export function FilesPanelButton() {
  // Read from the page on screen: matchRoute trails it while a navigation
  // settles, and the button arriving late pushed the other actions along.
  const page = useRouterState({ select: state => state.matches[state.matches.length - 1] });
  const moduleId = page?.routeId === "/questions"
    ? (page.search as { module?: string }).module
    : (page?.params as { moduleId?: string } | undefined)?.moduleId;
  if (page?.routeId === "/files/$documentId") return <FileSideButtons />;
  return moduleId ? <PanelToggle moduleId={moduleId} /> : null;
}

function PanelToggle({ moduleId }: { moduleId: string }) {
  const pane = usePdfPane(moduleId);
  const worksheet = useWorksheetOpen(moduleId);
  const chat = useChatShowing();
  const shown = pane.open && !chat;
  if (worksheet) return null;
  return <ToolButton hint={formatKeys(action("pdf.toggle-pane").keys)} label={shown ? "Hide files" : "Show files"} pressed={shown}
    onClick={() => updatePdfPane(moduleId, { open: !shown })}><PanelRight /></ToolButton>;
}
