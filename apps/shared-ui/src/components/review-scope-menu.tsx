import { homeModule } from "@/lib/home-activity";
import { useModules } from "@/lib/modules";
import { useSearch } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useModuleSectionNavigation, type ModuleSection } from "./module-section-menu";
import { Button } from "./ui/button";
import { MiddleTruncate } from "./middle-truncate";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

// Notes need one module; the shared sections also allow All modules.
export function ReviewScopeMenu({ page = "review", current }: { page?: ModuleSection; current?: string }) {
  const search = useSearch({ strict: false });
  const navigateSection = useModuleSectionNavigation();
  const selected = current ?? search.module;

  return <ModuleScopeMenu page={page} selected={selected} onSelect={value => void navigateSection(page, value)} />;
}

export function ModuleScopeMenu({ page, selected: scope, onSelect }: {
  page: ModuleSection | "home" | "statistics";
  selected?: string;
  onSelect: (id?: string) => void;
}) {
  const { data: modules = [] } = useModules();
  // Home and Statistics fall back to all modules when theirs is gone.
  const selected = page === "home" || page === "statistics" ? homeModule(modules, scope) : scope;
  const selectedModule = modules.find(module => module.id === selected);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="xs" className="-mr-[7px] -ml-1.5 inline-flex! min-w-0 max-w-[calc(100%+13px)]! gap-2.5 @max-[20rem]/path:gap-1 px-1.5 text-sm font-bold text-foreground" aria-label={`Select ${page} module`}>
            <MiddleTruncate text={selectedModule ? selectedModule.name || "Untitled module" : selected ? "Module" : "All modules"} />
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        }
      />
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          value={selected ?? ""}
          onValueChange={(value) => {
            if (page !== "files" && value === (selected ?? "")) return;
            onSelect(value || undefined);
          }}
        >
          {(page !== "notes") && <DropdownMenuRadioItem value="" closeOnClick>All modules</DropdownMenuRadioItem>}
          {modules.map((module) => (
            <DropdownMenuRadioItem key={module.id} value={module.id} closeOnClick>
              <MiddleTruncate text={module.name || "Untitled module"} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
