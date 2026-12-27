import { useState } from "react";
import { Search } from "lucide-react";
import NumberingSection from "@/components/settings/numbering-section";
import OutlineSection, { ContentsPageSection } from "@/components/settings/outline-section";
import { useSelector } from "@tanstack/react-store";
import { isTauri } from "@/lib/backend";
import { hasWebShell } from "@/lib/web-shell";
import { appStore } from "@/lib/store";
import { settingsCopy, type SettingCopy } from "@/components/settings/settings-copy";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useModules } from "@/lib/modules";

const rowClass = "grid grid-cols-3 items-center gap-2 @min-[22rem]:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]";
// With the Labs table of contents on, a fourth column turns it off per module.
const contentsRowClass = "grid grid-cols-4 items-center gap-2 @min-[22rem]:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]";
const moduleTitle = (name: string) => name || "Untitled module";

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
  const contents = useSelector(appStore, state => (isTauri() || hasWebShell()) && state.openNotesAsOutline);
  const row = contents ? contentsRowClass : rowClass;
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const modules = data?.filter(module => terms.every(term => moduleTitle(module.name).toLocaleLowerCase().includes(term)));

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
      <div className={`${row} text-center text-xs font-medium text-muted-foreground`}>
        <span className="hidden text-left @min-[22rem]:block">Module</span>
        <SettingColumn setting={settingsCopy.numbering} label="Chapter numbering" />
        <SettingColumn setting={settingsCopy.sidebar} label="Sidebar sections" />
        <SettingColumn setting={settingsCopy.foldable} label="Outline blocks" />
        {contents && <SettingColumn setting={settingsCopy.contentsPage} label="Open as contents" />}
      </div>
      {modules?.map(module => (
        <div key={module.id} className={`${row} min-h-8 justify-items-center`}>
          <span className="col-span-full min-w-0 max-w-full justify-self-start wrap-anywhere text-sm @min-[22rem]:col-span-1 @min-[22rem]:truncate" title={moduleTitle(module.name)}>{moduleTitle(module.name)}</span>
          <NumberingSection module={module} />
          <OutlineSection moduleId={module.id} moduleName={module.name} />
          {contents && <ContentsPageSection moduleId={module.id} moduleName={module.name} />}
        </div>
      ))}
      {modules?.length === 0 && <p role="status" className="text-sm text-muted-foreground">No matching modules.</p>}
    </section>
  );
}
