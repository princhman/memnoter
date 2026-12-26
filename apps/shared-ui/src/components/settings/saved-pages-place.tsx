import { useSelector } from "@tanstack/react-store";
import { appStore, setSavedPagesInReferences } from "@/lib/store";
import { settingRowClass } from "./setting-switch";
import { settingsCopy } from "./settings-copy";
import { StudyChoice } from "./study-option-fields";

/** Whether saved pages are listed among the files or under References. */
export function SavedPagesPlace() {
  const underReferences = useSelector(appStore, state => state.savedPagesInReferences);
  const setting = settingsCopy.savedPagesPlace;
  return <div id={setting.id} className={settingRowClass}>
    <div className="flex min-w-0 flex-col gap-1">
      <h2 className="font-medium">{setting.label}</h2>
      <p className="text-sm text-muted-foreground">{setting.description}</p>
    </div>
    <div className="shrink-0"><StudyChoice label={setting.label} value={underReferences ? "references" : "files"}
      choices={[["files", "Files"], ["references", "References"]]} onChange={value => setSavedPagesInReferences(value === "references")} /></div>
  </div>;
}
