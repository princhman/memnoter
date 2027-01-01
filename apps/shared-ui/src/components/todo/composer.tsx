import { useSelector } from "@tanstack/react-store";
import { Calendar, Flag, Plus } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { appStore } from "@/lib/store";
import { parseTrailingDate } from "@/lib/todo-date";
import { withoutMentions, type TodoText } from "@/lib/todo-mentions";
import type { Todo } from "@/lib/todos";
import { cn } from "@/lib/utils";
import { DateControl } from "./date-control";
import { dueLong, dueShort } from "./due-label";
import { TodoField } from "./field";
import { ModuleControl } from "./module-control";

export type ComposedTodo = Pick<Todo, "title" | "mentions" | "dueOn" | "deadlineOn" | "moduleId">;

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
  inputRef?: RefObject<HTMLElement | null>;
  onSubmit: (todo: ComposedTodo) => void;
  onArrowDown?: () => void;
}) {
  const ownRef = useRef<HTMLElement>(null);
  const input = inputRef ?? ownRef;
  const [value, setValue] = useState<TodoText>(() => ({ title: initialTitle, mentions: [] }));
  // A date picked by hand, or null for "No date", wins over the typed words.
  const [picked, setPicked] = useState<string | null>();
  const [chosenModule, setChosenModule] = useState<string>();
  const [dateOpen, setDateOpen] = useState(false);
  const deadlines = useSelector(appStore, state => state.todoDeadlines);
  const [pickedDeadline, setPickedDeadline] = useState<string>();
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const deadlineOn = deadlines ? pickedDeadline : undefined;
  const parsed = picked === undefined ? parseTrailingDate(withoutMentions(value), today, value.title) : null;
  const dueOn = picked === undefined ? parsed?.dueOn ?? defaultDueOn : picked ?? undefined;
  // On the page the controls stay out of the way until there is a todo to date.
  const shown = large || !!value.title;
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
    const title = (parsed?.title ?? value.title).trim();
    if (!title) return;
    onSubmit({ title, mentions: value.mentions.length ? value.mentions : undefined, dueOn, deadlineOn, moduleId: moduleId ?? (chooseModule ? chosenModule : undefined) });
    setValue({ title: "", mentions: [] });
    reset();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) submit();
    else if (event.key === "ArrowDown" && onArrowDown) onArrowDown();
    else return false;
    return true;
  };

  const moduleControl = chooseModule && <ModuleControl value={view.moduleId} onChange={setChosenModule} finalFocus={input} />;

  return (
    <div data-todo-composer className={cn("@container flex items-center gap-2.5 rounded-lg px-2", large ? "h-11 text-base" : "h-9 text-sm")}>
      <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <TodoField fieldRef={input} value={value} highlight={parsed} moduleId={moduleId ?? chosenModule}
        className={cn("flex-1", large ? "leading-6" : "leading-5")} label="Add a todo" placeholder="Add a todo"
        onChange={next => { setValue(next); if (!next.title) reset(); }} onKeyDown={onKeyDown} />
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
        {/* Wide enough for any date this year, so the module beside it stays put. With
            deadlines on, the deadline stays right beside the date instead. */}
        <div className={cn("flex", deadlines ? !large && "-ml-1.5" : cn("justify-end", large ? "min-w-22" : "min-w-26"))}>
          <DateControl value={view.dueOn} today={today} open={dateOpen} onOpenChange={setDateOpen} onChange={setPicked} finalFocus={input}
            className={cn(view.typed && "text-control-accent")}>
            {view.dueOn ? <><Calendar className="size-3.5" />{dueLong(view.dueOn, today)}</> : undefined}
          </DateControl>
        </div>
        {large ? moduleControl : <span className="w-6" />}
      </div>
    </div>
  );
}
