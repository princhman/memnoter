import { useState } from "react";
import { ArrowUpRight, ChevronDown, ListStart, Maximize2, PanelRight } from "lucide-react";
import { action, formatKeys } from "@/lib/shortcuts";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { IconTooltip } from "./ui/icon-tooltip";
import { ToolButton } from "./ui/tool-button";

const preferenceKey = "app-preference:pdfDestination";
const destinations = ["fullscreen", "beside", "files"] as const;
type Destination = typeof destinations[number];

function BesideNoteIcon() {
  return <span className="relative"><PanelRight /><ArrowUpRight strokeWidth={3} className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-background" /></span>;
}

const modes = {
  fullscreen: { label: "Open full screen", hint: formatKeys(action("pdf.open-fullscreen").keys), Icon: Maximize2 },
  files: { label: "Open in Files", hint: undefined, Icon: ListStart },
  beside: { label: "Open beside note", hint: formatKeys(action("pdf.open-beside").keys), Icon: BesideNoteIcon },
};

function readDestination(): Destination {
  try {
    const stored = localStorage.getItem(preferenceKey);
    return destinations.find(mode => mode === stored) ?? "fullscreen";
  }
  catch { return "fullscreen"; }
}

export function PdfViewDestination({ fullscreen, beside, files, split = false }: {
  fullscreen?: () => void;
  beside?: (() => void) | false;
  files?: () => void;
  split?: boolean;
}) {
  const [preferred, setPreferred] = useState(readDestination);
  const handlers = { fullscreen, beside, files };
  const options = destinations.filter(mode => handlers[mode] !== undefined);
  const active = handlers[preferred] ? preferred : options.find(mode => handlers[mode]);
  if (!active) return beside === false ? <ToolButton label={modes.beside.label} hint="Requires a module"
    disabled focusableWhenDisabled className="aria-disabled:opacity-50"><BesideNoteIcon /></ToolButton> : null;

  const { label, hint, Icon } = modes[active];
  const primary = <ToolButton label={label} hint={hint} className={split && options.length > 1 ? "rounded-r-none" : undefined}
    onClick={handlers[active] || undefined}><Icon /></ToolButton>;
  if (!split || options.length === 1) return primary;

  return <div className="inline-flex shrink-0 items-center rounded-md bg-muted/40">
    {primary}
    <DropdownMenu>
      <IconTooltip label="Choose PDF destination">
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="w-5 rounded-l-none" aria-label="Choose PDF destination" />}>
          <ChevronDown className="size-3" />
        </DropdownMenuTrigger>
      </IconTooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={active}>
          {options.map(mode => {
            const { label, Icon } = modes[mode];
            const run = handlers[mode];
            return <DropdownMenuRadioItem key={mode} value={mode} showIndicator={false} disabled={!run} onClick={() => {
              if (!run) return;
              setPreferred(mode);
              try { localStorage.setItem(preferenceKey, mode); } catch { /* Storage may be unavailable. */ }
              run();
            }}>
              <Icon />{label}{!run && <span className="ml-1 text-xs">Requires a module</span>}
            </DropdownMenuRadioItem>;
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}
