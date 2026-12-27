import { useId } from "react";
import { Check } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SettingCopy } from "./settings-copy";

export const settingRowClass = "flex scroll-mt-4 items-start justify-between gap-4";

/** Names a feature this build lacks and says where it works, in place of its switch. */
export function DesktopOnlySetting({ setting }: { setting: SettingCopy }) {
  return (
    <div id={setting.id} className={settingRowClass}>
      <div className="flex flex-col gap-1">
        <h2 className="font-medium">{setting.label}</h2>
        {setting.description && <p className="text-sm text-muted-foreground">{setting.description}</p>}
      </div>
      <span className="shrink-0 text-sm leading-6 text-muted-foreground">Desktop only</span>
    </div>
  );
}

export function SettingSwitch({ setting, checked, disabled, onCheckedChange, moduleName }: {
  setting: SettingCopy;
  checked: boolean;
  disabled?: boolean;
  moduleName?: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  const labelId = useId();
  const descriptionId = useId();
  if (moduleName !== undefined) {
    const label = `${setting.label} for ${moduleName || "Untitled module"}`;
    return (
      <Tooltip>
        <span className="relative inline-flex size-4">
          <TooltipTrigger render={
            <input
              type="checkbox"
              aria-label={label}
              checked={checked}
              disabled={disabled}
              onChange={event => onCheckedChange(event.target.checked)}
              className={"peer size-full cursor-pointer appearance-none rounded border border-muted-foreground checked:border-control-accent checked:bg-control-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50 forced-colors:appearance-auto" /* lint-allow: surface-outline (checkbox control) */}
            />
          } />
          <Check aria-hidden="true" className="pointer-events-none absolute inset-0 hidden size-full p-0.5 text-background peer-checked:block peer-disabled:opacity-50 forced-colors:invisible" />
        </span>
        <TooltipContent className="flex-col items-start">
          <strong className="font-medium">{label}</strong>
          {setting.description && <span>{setting.description}</span>}
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <label id={setting.id} className={settingRowClass}>
      <div className="flex flex-col gap-1">
        <h2 id={labelId} className="font-medium">{setting.label}</h2>
        {setting.description && <p id={descriptionId} className="text-sm text-muted-foreground">{setting.description}</p>}
      </div>
      <Switch className="mt-0.5" aria-labelledby={labelId} aria-describedby={setting.description ? descriptionId : undefined} checked={checked} disabled={disabled}
        onCheckedChange={onCheckedChange} />
    </label>
  );
}
