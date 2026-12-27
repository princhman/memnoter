import { ListTree, PanelLeft } from "lucide-react";
import { useSelector } from "@tanstack/react-store";
import { appStore, setOpenNotesAsOutline, setSidebarHeadingDepth } from "@/lib/store";
import { LabFeature } from "./lab-feature";
import { settingsCopy } from "./settings-copy";

export function NoteOutlineLabs({ showOutline, showSidebarDepth }: { showOutline: boolean; showSidebarDepth: boolean }) {
  const enabled = useSelector(appStore, state => state.openNotesAsOutline);
  const depth = useSelector(appStore, state => state.sidebarHeadingDepth);
  const setting = settingsCopy.sidebarHeadingDepth;
  return (
    <>
      {showOutline && <LabFeature icon={ListTree} setting={settingsCopy.noteOutline} checked={enabled} onCheckedChange={setOpenNotesAsOutline} />}
      {showSidebarDepth && (
        <section aria-label={setting.label} className="flex gap-3 rounded-lg bg-muted/50 p-4">
          <PanelLeft aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <span className="font-medium">{setting.label}</span>
            <span className="text-muted-foreground">{setting.description}</span>
            <select id={setting.id} value={depth} onChange={event => setSidebarHeadingDepth(event.target.value)}
              className="form-menu-select mt-2 min-h-8 max-w-full self-start rounded-lg bg-background px-2.5 py-1 text-sm text-foreground">
              <option value="1">Top level only</option>
              <option value="2">2 levels</option>
              <option value="3">3 levels</option>
              <option value="all">All headings</option>
            </select>
          </label>
        </section>
      )}
    </>
  );
}
