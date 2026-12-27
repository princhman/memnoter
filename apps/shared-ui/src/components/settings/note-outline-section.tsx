import { ListTree } from "lucide-react";
import { useSelector } from "@tanstack/react-store";
import { appStore, setOpenNotesAsOutline, setSidebarHeadingDepth } from "@/lib/store";
import { LabFeature } from "./lab-feature";
import { settingsCopy } from "./settings-copy";
import { settingRowClass } from "./setting-switch";

export function NoteOutlineLabs() {
  const enabled = useSelector(appStore, state => state.openNotesAsOutline);
  return <LabFeature icon={ListTree} setting={settingsCopy.noteOutline} checked={enabled} onCheckedChange={setOpenNotesAsOutline} />;
}

export function SidebarHeadingDepthSetting() {
  const depth = useSelector(appStore, state => state.sidebarHeadingDepth);
  const setting = settingsCopy.sidebarHeadingDepth;
  return (
    <div className={settingRowClass}>
      <div className="flex flex-col gap-1">
        <h2 className="font-medium"><label htmlFor={setting.id}>{setting.label}</label></h2>
        <p id={`${setting.id}-description`} className="text-sm text-muted-foreground">{setting.description}</p>
      </div>
      <select id={setting.id} value={depth} aria-describedby={`${setting.id}-description`} onChange={event => setSidebarHeadingDepth(event.target.value)}
        className="form-menu-select min-h-8 shrink-0 rounded-lg bg-muted px-2.5 py-1 text-sm text-foreground">
        <option value="1">Top level only</option>
        <option value="2">2 levels</option>
        <option value="3">3 levels</option>
        <option value="all">All headings</option>
      </select>
    </div>
  );
}
