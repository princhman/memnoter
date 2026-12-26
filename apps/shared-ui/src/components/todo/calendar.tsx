import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { isComposingKey } from "@/lib/shortcuts";
import { dateKey } from "@/lib/todo-date";
import { cn } from "@/lib/utils";

const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const weekdayName = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const dayName = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

// 1 is Monday and 7 is Sunday, as in Intl week data.
function firstWeekday() {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
    weekInfo?: { firstDay: number };
    getWeekInfo?: () => { firstDay: number };
  };
  return (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1;
}

export function parseKey(key: string) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

// The same day in another month, or that month's last day when it is shorter.
function addMonths(date: Date, months: number) {
  const last = new Date(date.getFullYear(), date.getMonth() + months + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + months, Math.min(date.getDate(), last));
}

export function Calendar({ value, today, onSelect, onLeaveTop, onLeaveBottom, focusRef }: {
  value?: string;
  today: Date;
  onSelect: (key: string) => void;
  onLeaveTop: () => void;
  onLeaveBottom: () => void;
  // Lets the rows around the grid move focus into it.
  focusRef: { current: (() => void) | null };
}) {
  const [cursor, setCursor] = useState(() => value ? parseKey(value) : today);
  const grid = useRef<HTMLDivElement>(null);
  const shouldFocus = useRef(false);
  const focusCursor = () => grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  focusRef.current = focusCursor;
  useEffect(() => {
    if (!shouldFocus.current) return;
    shouldFocus.current = false;
    focusCursor();
  }, [cursor]);

  const first = firstWeekday();
  const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  // getDay counts from Sunday; `first` counts from Monday.
  const lead = (monthStart.getDay() - first % 7 + 7) % 7;
  // Always six weeks, so paging months never moves what is below the grid.
  const days = Array.from({ length: 42 }, (_, index) => addDays(monthStart, index - lead));
  const todayKey = dateKey(today);
  const cursorKey = dateKey(cursor);

  const move = (date: Date) => { shouldFocus.current = true; setCursor(date); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event.nativeEvent)) return;
    const column = (cursor.getDay() - first % 7 + 7) % 7;
    const sameMonth = (date: Date) => date.getMonth() === cursor.getMonth();
    const actions: Record<string, () => void> = {
      ArrowLeft: () => move(addDays(cursor, -1)),
      ArrowRight: () => move(addDays(cursor, 1)),
      ArrowUp: () => sameMonth(addDays(cursor, -7)) ? move(addDays(cursor, -7)) : onLeaveTop(),
      ArrowDown: () => sameMonth(addDays(cursor, 7)) ? move(addDays(cursor, 7)) : onLeaveBottom(),
      Home: () => move(addDays(cursor, -column)),
      End: () => move(addDays(cursor, 6 - column)),
      PageUp: () => move(addMonths(cursor, -1)),
      PageDown: () => move(addMonths(cursor, 1)),
    };
    const run = actions[event.key];
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  };

  return (
    <div className="py-1">
      <div className="flex h-7 items-center pl-1.5">
        <span className="flex-1 text-sm font-medium" aria-live="polite">{monthName.format(cursor)}</span>
        <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Previous month"
          disabled={cursor.getFullYear() * 12 + cursor.getMonth() <= today.getFullYear() * 12 + today.getMonth()} onClick={() => setCursor(addMonths(cursor, -1))}><ChevronLeft className="size-3.5" /></Button>
        <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Next month" onClick={() => setCursor(addMonths(cursor, 1))}><ChevronRight className="size-3.5" /></Button>
      </div>
      <div className="grid grid-cols-7 justify-items-center text-xs text-muted-foreground" aria-hidden="true">
        {days.slice(0, 7).map(day => <span key={day.getDay()} className="flex h-6 items-center">{weekdayName.format(day).slice(0, 2)}</span>)}
      </div>
      <div ref={grid} role="grid" aria-label={monthName.format(cursor)} onKeyDown={onKeyDown}>
        {[0, 1, 2, 3, 4, 5].map(week => (
          <div key={week} role="row" className="grid grid-cols-7 justify-items-center">
            {days.slice(week * 7, week * 7 + 7).map(day => {
              const key = dateKey(day);
              // Past days are shown but cannot be picked.
              const past = key < todayKey;
              return (
                <button key={key} type="button" role="gridcell" data-date={key}
                  tabIndex={key === cursorKey ? 0 : -1}
                  aria-label={dayName.format(day)}
                  aria-selected={key === value}
                  aria-current={key === todayKey ? "date" : undefined}
                  aria-disabled={past || undefined}
                  onClick={() => { if (!past) onSelect(key); }}
                  className={cn(
                    "size-7 rounded-md text-xs tabular-nums outline-hidden hover:bg-accent focus-visible:inset-ring-2 focus-visible:inset-ring-ring",
                    day.getMonth() !== cursor.getMonth() && "text-muted-foreground/60",
                    past && "cursor-default text-muted-foreground/40 hover:bg-transparent",
                    key === todayKey && "font-bold text-control-accent",
                    key === value && "bg-primary text-primary-foreground hover:bg-primary",
                  )}>
                  {day.getDate()}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
