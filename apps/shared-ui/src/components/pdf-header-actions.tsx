import { MentionedIn } from "./mentions";
import { useMatchRoute, useRouterState } from "@tanstack/react-router";
import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { FileCreateMenu } from "./file-create-menu";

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
