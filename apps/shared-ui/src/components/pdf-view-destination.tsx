import { useSyncExternalStore, type ComponentProps } from "react";
import { ArrowUpRight, ChevronDown, FileQuestionMark, ListStart, Maximize2, PanelRight } from "lucide-react";
import { formatKeys } from "@/lib/shortcuts";
import { openBesideQuestionsLabel, openBesideWorksheetLabel, pdfDestinationActions, pdfDestinationLabels, pdfDestinations, runPdfDestinationShortcut, type PdfDestination, type PdfDestinationHandlers } from "@/lib/pdf-destinations";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { IconTooltip } from "./ui/icon-tooltip";
import { Kbd } from "./ui/kbd";
import { ToolButton } from "./ui/tool-button";

const preferenceKey = "app-preference:pdfDestination";
let inMemoryPreference: PdfDestination | null = null;
const preferenceListeners = new Set<() => void>();

function BesideIcon() {
  return <span className="relative"><PanelRight /><ArrowUpRight strokeWidth={3} className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-background" /></span>;
}

function BesideQuestionsIcon() {
  return <span className="relative"><PanelRight /><FileQuestionMark strokeWidth={3} className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-background" /></span>;
}

const modes = {
  fullscreen: { label: pdfDestinationLabels.fullscreen, Icon: Maximize2 },
  files: { label: pdfDestinationLabels.files, Icon: ListStart },
  beside: { label: pdfDestinationLabels.beside, Icon: BesideIcon },
};

function readDestination(): PdfDestination | null {
  if (inMemoryPreference) return inMemoryPreference;
  try {
    const stored = localStorage.getItem(preferenceKey);
    return pdfDestinations.find(mode => mode === stored) ?? null;
  }
  catch { return null; }
}

function subscribeToDestination(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== preferenceKey && event.key !== null) return;
    inMemoryPreference = null;
    notify();
  };
  preferenceListeners.add(notify);
  window.addEventListener("storage", onStorage);
  return () => {
    preferenceListeners.delete(notify);
    window.removeEventListener("storage", onStorage);
  };
}

function rememberDestination(destination: PdfDestination) {
  try {
    localStorage.setItem(preferenceKey, destination);
    inMemoryPreference = null;
  } catch { inMemoryPreference = destination; }
  for (const notify of preferenceListeners) notify();
}

export function PdfViewDestination({ fullscreen, beside, files, besideWorksheet = false, besideQuestions = false, split = false, defaultDestination = "fullscreen", menuLabel = "Choose PDF destination", container }: {
  fullscreen?: () => void;
  beside?: (() => void) | false;
  files?: () => void;
  besideWorksheet?: boolean;
  besideQuestions?: boolean;
  split?: boolean;
  defaultDestination?: PdfDestination;
  menuLabel?: string;
  container?: ComponentProps<typeof DropdownMenuContent>["container"];
}) {
  const preferred = useSyncExternalStore(subscribeToDestination, readDestination, () => null);
  const handlers: PdfDestinationHandlers = { fullscreen, beside: beside || undefined, files };
  const options = pdfDestinations.filter(mode => handlers[mode]);
  const primaryDestination = preferred ?? defaultDestination;
  const active = handlers[primaryDestination] ? primaryDestination : options[0];
  if (!active) return beside === false ? <ToolButton label={modes.beside.label} hint="Requires a module"
    disabled focusableWhenDisabled className="aria-disabled:opacity-50"><BesideIcon /></ToolButton> : null;

  const modeFor = (mode: PdfDestination) => {
    if (mode !== "beside") return modes[mode];
    if (besideWorksheet) return { label: openBesideWorksheetLabel, Icon: BesideIcon };
    if (besideQuestions) return { label: openBesideQuestionsLabel, Icon: BesideQuestionsIcon };
    return modes.beside;
  };
  const { Icon, label } = modeFor(active);
  const primary = <ToolButton label={label} hint={formatKeys(pdfDestinationActions[active].keys)} className={split ? "rounded-r-none" : undefined}
    onClick={handlers[active]}><Icon /></ToolButton>;
  if (!split) return primary;

  return <span data-pdf-destination className="inline-flex shrink-0 items-center rounded-md bg-muted/40"
    onKeyDown={event => {
      if (runPdfDestinationShortcut(event.nativeEvent, handlers)) event.stopPropagation();
    }}>
    {primary}
    <DropdownMenu modal={!container}>
      <IconTooltip label={menuLabel}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="w-5 rounded-l-none" aria-label={menuLabel} />}>
          <ChevronDown className="size-3" />
        </DropdownMenuTrigger>
      </IconTooltip>
      <DropdownMenuContent align="end" container={container}>
        <DropdownMenuRadioGroup value={active}>
          {options.map(mode => {
            const { Icon, label } = modeFor(mode);
            return <DropdownMenuRadioItem key={mode} value={mode} showIndicator={false} onClick={() => {
              rememberDestination(mode);
              handlers[mode]?.();
            }}>
              <Icon />{label}<Kbd className="ml-auto bg-transparent pl-3">{formatKeys(pdfDestinationActions[mode].keys)}</Kbd>
            </DropdownMenuRadioItem>;
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </span>;
}
