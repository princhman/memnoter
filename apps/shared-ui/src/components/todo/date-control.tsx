import { Popover } from "@base-ui/react/popover";
import { Calendar as CalendarIcon, Flag } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { IconTooltip } from "@/components/icon-tooltip";
import { Button } from "@/components/ui/button";
import { menuRowClass, menuSurfaceClass } from "@/components/ui/surface";
import { isComposingKey } from "@/lib/shortcuts";
import { dateKey, parseTrailingDate } from "@/lib/todo-date";
import { cn } from "@/lib/utils";
import { Calendar } from "./calendar";
import { dueLong } from "./due-label";

const kinds = {
  date: { label: "Date", popup: "Due date", none: "No date", icon: CalendarIcon },
  deadline: { label: "Deadline", popup: "Deadline", none: "No deadline", icon: Flag },
};

// With deadlines on, every deadline ends and every date starts on one line, in the rows
// and in the add row, so the space between them never varies. The list measures how
// wide its dates are; see `--todo-date-width` there.
export const dateColumn = "@lg:min-w-[var(--todo-date-width,1.5rem)] @lg:justify-start";

// The one date control: a quiet icon until a value is shown.
export function DateControl({ kind = "date", value, children, today, open, onOpenChange, onChange, finalFocus, className, tabIndex }: {
  kind?: keyof typeof kinds;
  value?: string;
  // What the button shows; a bare icon by default.
  children?: ReactNode;
  today: Date;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (dueOn: string | null) => void;
  finalFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
  className?: string;
  tabIndex?: number;
}) {
  const { label, popup, none, icon: Icon } = kinds[kind];
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <IconTooltip label={label} disabled={open}>
        <Popover.Trigger render={
          <Button variant="ghost" size="xs" tabIndex={tabIndex} aria-label={value ? `${label}: ${dueLong(value, today)}` : label}
            className={cn("min-w-6 shrink-0 px-1 font-normal text-muted-foreground aria-expanded:bg-muted", className)}>
            {children ?? <Icon className="size-3.5" />}
          </Button>
        } />
      </IconTooltip>
      <Popover.Portal>
        <Popover.Positioner className="isolate z-50 outline-none" side="bottom" align="end" sideOffset={4}>
          <Popover.Popup finalFocus={finalFocus} aria-label={popup}
            className={cn(menuSurfaceClass, "w-57 origin-(--transform-origin) outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none")}>
            <DateChoices noneLabel={none} value={value} today={today} onSelect={dueOn => { onOpenChange(false); onChange(dueOn); }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function DateChoices({ noneLabel, value, today, onSelect }: { noneLabel: string; value?: string; today: Date; onSelect: (dueOn: string | null) => void }) {
  const rows = useRef<HTMLDivElement>(null);
  const none = useRef<HTMLButtonElement>(null);
  const focusGrid = useRef<(() => void) | null>(null);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const presets = [
    { label: "Today", dueOn: dateKey(today) },
    { label: "Tomorrow", dueOn: dateKey(tomorrow) },
    // The same day the typed words "next week" mean.
    { label: "Next week", dueOn: parseTrailingDate("x next week", today)?.dueOn },
  ];
  const presetButtons = () => Array.from(rows.current?.querySelectorAll<HTMLElement>("[data-preset]") ?? []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event.nativeEvent)) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    const buttons = presetButtons();
    const index = buttons.indexOf(event.target as HTMLElement);
    if (index === -1) {
      if (event.target !== none.current) return;
      event.preventDefault();
      if (step === -1) focusGrid.current?.();
      else buttons[0]?.focus();
      return;
    }
    event.preventDefault();
    if (buttons[index + step]) buttons[index + step].focus();
    else if (step === 1) focusGrid.current?.();
    else none.current?.focus();
  };
  return (
    <div ref={rows} onKeyDown={onKeyDown}>
      {presets.map(preset => preset.dueOn && (
        <button key={preset.label} type="button" data-preset className={menuRowClass} onClick={() => onSelect(preset.dueOn!)}>
          <span>{preset.label}</span>
          <span className="ml-auto pl-4 text-xs text-muted-foreground">{dueLong(preset.dueOn, today)}</span>
        </button>
      ))}
      <Calendar value={value} today={today} onSelect={onSelect} focusRef={focusGrid}
        onLeaveTop={() => presetButtons().slice(-1)[0]?.focus()}
        onLeaveBottom={() => none.current?.focus()} />
      <button ref={none} type="button" className={menuRowClass} onClick={() => onSelect(null)}>{noneLabel}</button>
    </div>
  );
}
