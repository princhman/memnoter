import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, ListTree } from "lucide-react";
import { setModuleNavigationPreference } from "@/lib/store";
import { ToolButton } from "./ui/tool-button";

/** In the header: read the whole note as text, or go back to its Contents list. */
export function ContentsToggle({ moduleId, contents }: { moduleId: string; contents: boolean }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById("page-actions-slot")), []);
  return slot && createPortal(
    <ToolButton label={contents ? "Show as text" : "Show as contents"} side="bottom"
      onClick={() => setModuleNavigationPreference(moduleId, "openNotesAsOutline", !contents)}>
      {contents ? <FileText /> : <ListTree />}
    </ToolButton>, slot);
}
