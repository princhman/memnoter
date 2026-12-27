import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SettingSwitch } from "./setting-switch";
import type { SettingCopy } from "./settings-copy";

/** One feature in Labs: its switch, with everything that belongs to it below. */
export function LabFeature({ setting, icon: Icon, checked, disabled, onCheckedChange, children }: {
  setting: SettingCopy; icon: LucideIcon; checked: boolean; disabled?: boolean; onCheckedChange: (checked: boolean) => void; children?: ReactNode;
}) {
  return (
    <section aria-label={setting.label} className="flex gap-3 rounded-lg bg-muted/50 p-4">
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <SettingSwitch setting={setting} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
        {children && <div className="flex flex-col gap-6 text-sm empty:hidden">{children}</div>}
      </div>
    </section>
  );
}
