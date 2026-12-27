import { useSelector } from "@tanstack/react-store";
import { appStore, setParagraphSpacing } from "@/lib/store";
import { settingRowClass } from "./setting-switch";
import { settingsCopy } from "./settings-copy";

export function ParagraphSpacingSetting() {
  const spacing = useSelector(appStore, state => state.paragraphSpacing);
  const setting = settingsCopy.paragraphSpacing;
  return (
    <div className={settingRowClass}>
      <div className="flex flex-col gap-1">
        <h2 className="font-medium"><label htmlFor={setting.id}>{setting.label}</label></h2>
        <p id={`${setting.id}-description`} className="text-sm text-muted-foreground">{setting.description}</p>
      </div>
      <select id={setting.id} value={spacing} aria-describedby={`${setting.id}-description`} onChange={event => setParagraphSpacing(event.target.value)}
        className="form-menu-select min-h-8 shrink-0 rounded-lg bg-muted px-2.5 py-1 text-sm text-foreground">
        <option value="compact">Compact</option>
        <option value="normal">Normal</option>
        <option value="relaxed">Relaxed</option>
        <option value="spacious">Spacious</option>
      </select>
    </div>
  );
}
