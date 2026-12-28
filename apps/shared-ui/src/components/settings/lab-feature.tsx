import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { DesktopOnlySetting, SettingSwitch } from "./setting-switch";
import type { SettingCopy } from "./settings-copy";

type LabSwitch = { checked: boolean; disabled?: boolean; onCheckedChange: (checked: boolean) => void; children?: ReactNode };

/** One feature in Labs: its switch, with everything that belongs to it below. */
export function LabFeature({ children, setting, icon, ...toggle }: LabSwitch & { setting: SettingCopy; icon: LucideIcon }) {
  return <LabRow setting={setting} icon={icon}>
    <SettingSwitch setting={setting} {...toggle} />
    {children && <div className="flex flex-col gap-6 text-sm empty:hidden">{children}</div>}
  </LabRow>;
}

export function DesktopOnlyLab({ setting, icon }: { setting: SettingCopy; icon: LucideIcon }) {
  return <LabRow setting={setting} icon={icon}><DesktopOnlySetting setting={setting} /></LabRow>;
}

function LabRow({ setting, icon: Icon, children }: { setting: SettingCopy; icon: LucideIcon; children: ReactNode }) {
  return (
    <section aria-label={setting.label} className="flex gap-3 rounded-lg bg-muted/50 p-4">
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        {children}
      </div>
    </section>
  );
}
