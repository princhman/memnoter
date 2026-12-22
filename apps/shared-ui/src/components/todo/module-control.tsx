import { BookOpen } from "lucide-react";
import type { RefObject } from "react";
import { IconTooltip } from "@/components/icon-tooltip";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useModules } from "@/lib/modules";

export function ModuleControl({ value, onChange, finalFocus, header = false }: {
  value?: string;
  // An icon among the app header's actions; the name is shown elsewhere.
  header?: boolean;
  onChange: (moduleId: string | undefined) => void;
  finalFocus: RefObject<HTMLElement | null>;
}) {
  const { data: modules = [] } = useModules();
  const selected = modules.find(module => module.id === value);
  const name = selected ? selected.name || "Untitled module" : undefined;
  return (
    <DropdownMenu>
      <IconTooltip label="Module">
        <DropdownMenuTrigger render={
          <Button variant="ghost" size={header ? "icon-sm" : "xs"} aria-label={name ? `Module: ${name}` : "Module"}
            className={header ? undefined : "min-w-6 shrink-0 px-1 font-normal text-muted-foreground aria-expanded:bg-muted"}>
            <BookOpen className={header ? undefined : "size-3.5"} />
            {!header && name && <span className="max-w-32 truncate">{name}</span>}
          </Button>
        } />
      </IconTooltip>
      <DropdownMenuContent align="end" finalFocus={finalFocus}>
        <DropdownMenuRadioGroup value={value ?? ""} onValueChange={next => onChange(next || undefined)}>
          <DropdownMenuRadioItem value="" closeOnClick>No module</DropdownMenuRadioItem>
          {modules.map(module => <DropdownMenuRadioItem key={module.id} value={module.id} closeOnClick>{module.name || "Untitled module"}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
