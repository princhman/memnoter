import { useState } from "react";
import { Search } from "lucide-react";
import NumberingSection from "@/components/settings/numbering-section";
import OutlineSection from "@/components/settings/outline-section";
import { settingsCopy, type SettingCopy } from "@/components/settings/settings-copy";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useModules } from "@/lib/modules";

const rowClass = "grid grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))] items-center gap-2";

function SettingColumn({ setting, label }: { setting: SettingCopy; label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger id={setting.id} render={<span tabIndex={0}>{label}</span>} />
      <TooltipContent>{setting.description}</TooltipContent>
    </Tooltip>
  );
}

export function ModulePicker() {
  const [query, setQuery] = useState("");
  const { data, isPending, error } = useModules();
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const modules = data?.filter(module => terms.every(term => module.name.toLocaleLowerCase().includes(term)));

  if (error) return <p role="alert" className="text-sm text-destructive">{error.message}</p>;
  if (!data?.length) {
    return <p className="text-sm text-muted-foreground">{isPending ? "Loading modules…" : "No modules yet."}</p>;
  }

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Module navigation settings">
      <div className="relative w-full max-w-56">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2 size-4 text-muted-foreground" />
        <Input type="search" aria-label="Search modules" placeholder="Search modules" value={query}
          onChange={event => setQuery(event.target.value)} className="bg-muted pl-9" />
      </div>
      <div className={`${rowClass} text-center text-xs font-medium text-muted-foreground`}>
        <span className="text-left">Module</span>
        <SettingColumn setting={settingsCopy.numbering} label="Chapter numbering" />
        <SettingColumn setting={settingsCopy.sidebar} label="Sidebar sections" />
        <SettingColumn setting={settingsCopy.foldable} label="Outline blocks" />
      </div>
      {modules?.map(module => (
        <div key={module.id} className={`${rowClass} min-h-8 justify-items-center`}>
          <span className="min-w-0 max-w-full justify-self-start truncate text-sm" title={module.name}>{module.name}</span>
          <NumberingSection module={module} />
          <OutlineSection moduleId={module.id} moduleName={module.name} />
        </div>
      ))}
      {modules?.length === 0 && <p role="status" className="text-sm text-muted-foreground">No matching modules.</p>}
    </section>
  );
}
