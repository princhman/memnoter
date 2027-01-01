import { useSelector } from "@tanstack/react-store";
import { Calendar, Flag, Plus } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { isComposingKey } from "@/lib/shortcuts";
import { appStore } from "@/lib/store";
import { dateKey, parseTrailingDate } from "@/lib/todo-date";
import { cn } from "@/lib/utils";
import { DateControl } from "./date-control";
import { dueLong, dueShort } from "./due-label";
import { HighlightField } from "./highlight-field";
import { ModuleControl } from "./module-control";

export type ComposedTodo = { title: string; dueOn?: string; deadlineOn?: string; moduleId?: string };

// As long as the controls' opacity transition.
const FADE_MS = 120;

// The add row, shared by the page and quick capture.
export function TodoComposer({ today, defaultDueOn, moduleId, chooseModule = false, large = false, initialTitle = "", inputRef, onSubmit, onArrowDown }: {
  today: Date;
  // Where a todo goes when nothing else dates it, such as the Today view.
  defaultDueOn?: string;
  moduleId?: string;
  // Offers a module when the surroundings do not already give one.
  chooseModule?: boolean;
  large?: boolean;
  initialTitle?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  onSubmit: (todo: ComposedTodo) => void;
  onArrowDown?: () => void;
}) {
  const ownRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownRef;
  const [value, setValue] = useState(initialTitle);
  // A date picked by hand, or null for "No date", wins over the typed words.
  const [picked, setPicked] = useState<string | null>();
  const [chosenModule, setChosenModule] = useState<string>();
  const [dateOpen, setDateOpen] = useState(false);
  const deadlines = useSelector(appStore, state => state.todoDeadlines);
  const [pickedDeadline, setPickedDeadline] = useState<string>();
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const deadlineOn = deadlines ? pickedDeadline : undefined;
  const parsed = picked === undefined ? parseTrailingDate(value, today) : null;
  const dueOn = picked === undefined ? parsed?.dueOn ?? defaultDueOn : picked ?? undefined;
  // On the page the controls stay out of the way until there is a todo to date.
  const shown = large || !!value;
  // While they fade out they keep what they showed.
  const held = useRef({ dueOn, deadlineOn, moduleId: chosenModule, typed: !!parsed });
  if (shown) held.current = { dueOn, deadlineOn, moduleId: chosenModule, typed: !!parsed };
  const view = held.current;
  // Then a deadline lets go of its width, which the field needs in a narrow window.
  const [, setFaded] = useState(0);
  useEffect(() => {
    if (shown || !held.current.deadlineOn) return;
    const timer = window.setTimeout(() => {
      held.current = { ...held.current, deadlineOn: undefined };
      setFaded(count => count + 1);
    }, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  // An emptied field starts over, for this todo and the next.
  const reset = () => {
    setPicked(undefined);
    setPickedDeadline(undefined);
    setChosenModule(undefined);
  };
  const submit = () => {
    const title = (parsed?.title ?? value).trim();
    if (!title) return;
    onSubmit({ title, dueOn, deadlineOn, moduleId: moduleId ?? (chooseModule ? chosenModule : undefined) });
    setValue("");
    reset();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); submit(); }
    else if (event.key === "ArrowDown" && onArrowDown) { event.preventDefault(); onArrowDown(); }
  };

  const moduleControl = chooseModule && <ModuleControl value={view.moduleId} onChange={setChosenModule} finalFocus={input} />;

  return (
    <div data-todo-composer className={cn("@container flex items-center gap-2.5 rounded-lg px-2", large ? "h-11 text-base" : "h-9 text-sm")}>
      <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <HighlightField ref={input as RefObject<HTMLInputElement | HTMLTextAreaElement | null>} value={value} highlight={parsed}
        className={cn("flex-1", large ? "leading-6" : "leading-5")} placeholder="Add a todo" aria-label="Add a todo"
        onChange={event => { setValue(event.target.value); if (!event.target.value) reset(); }} onKeyDown={onKeyDown} />
      {/* On the page each control holds its place in the rows' columns: module, deadline,
          date, then an empty menu column. Quick capture has no list to line up with, so
          its last glyph is as far in as the plus is. */}
      <div data-todo-controls inert={!shown}
        className={cn("flex shrink-0 items-center gap-2.5 transition-opacity duration-[120ms] ease-out motion-reduce:transition-none",
          large && "-mr-[5px] [&_button]:min-w-0", !shown && "opacity-0")}>
        {!large && moduleControl}
        {deadlines && (
          <DateControl kind="deadline" value={view.deadlineOn} today={today} open={deadlineOpen} onOpenChange={setDeadlineOpen}
            onChange={deadlineOn => setPickedDeadline(deadlineOn ?? undefined)} finalFocus={input}>
            {view.deadlineOn ? <><Flag className="size-3.5" />{dueShort(view.deadlineOn, today)}</> : undefined}
          </DateControl>
        )}
        {/* Wide enough for any date, so the module beside it stays put. On the page the date
            starts at the left of that room, so the two icons keep one gap. With deadlines on,
            the deadline stays right beside the date instead. */}
        <div className={cn("flex", deadlines ? !large && "-ml-1.5" : large ? "min-w-22 justify-end" : "min-w-26")}>
          <DateControl value={view.dueOn} today={today} open={dateOpen} onOpenChange={setDateOpen} onChange={setPicked} finalFocus={input}
            className={cn(view.typed && "text-control-accent")}>
            {view.dueOn ? <><Calendar className="size-3.5" />
              {/* A year makes the weekday too wide for the room held here, so say it as the row will. */}
              {(view.dueOn.startsWith(dateKey(today).slice(0, 5)) ? dueLong : dueShort)(view.dueOn, today)}</> : undefined}
          </DateControl>
        </div>
        {large ? moduleControl : <span className="w-6" />}
      </div>
    </div>
  );
}
