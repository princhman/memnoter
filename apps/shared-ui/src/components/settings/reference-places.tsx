import { useSelector } from "@tanstack/react-store";
import { appStore, setReferencesInSidebar, setSavedPagesInReferences } from "@/lib/store";
import { settingRowClass } from "./setting-switch";
import { settingsCopy, type SettingCopy } from "./settings-copy";
import { StudyChoice } from "./study-option-fields";

function Place({ setting, value, choices, onChange }: {
  setting: SettingCopy; value: string; choices: readonly (readonly [string, string])[]; onChange: (value: string) => void;
}) {
  return <div id={setting.id} className={settingRowClass}>
    <div className="flex min-w-0 flex-col gap-1">
      <h2 className="font-medium">{setting.label}</h2>
      <p className="text-sm text-muted-foreground">{setting.description}</p>
    </div>
    <div className="shrink-0"><StudyChoice label={setting.label} value={value} choices={choices} onChange={onChange} /></div>
  </div>;
}

/** Where the app lists references and saved pages. */
export function ReferencePlaces() {
  const inSidebar = useSelector(appStore, state => state.referencesInSidebar);
  const underReferences = useSelector(appStore, state => state.savedPagesInReferences);
  return <>
    <Place setting={settingsCopy.referencesPlace} value={inSidebar ? "sidebar" : "files"} choices={[["files", "Files"], ["sidebar", "Sidebar"]]}
      onChange={value => setReferencesInSidebar(value === "sidebar")} />
    <Place setting={settingsCopy.savedPagesPlace} value={underReferences ? "references" : "files"} choices={[["files", "Files"], ["references", "References"]]}
      onChange={value => setSavedPagesInReferences(value === "references")} />
  </>;
}
