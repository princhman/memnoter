import { Calendar, Plus } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { isComposingKey } from "@/lib/shortcuts";
import { parseTrailingDate } from "@/lib/todo-date";
import { cn } from "@/lib/utils";
import { DateControl } from "./date-control";
import { dueLong } from "./due-label";
import { HighlightField } from "./highlight-field";
import { ModuleControl } from "./module-control";

export type ComposedTodo = { title: string; dueOn?: string; moduleId?: string };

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
  const parsed = picked === undefined ? parseTrailingDate(value, today) : null;
  const dueOn = picked === undefined ? parsed?.dueOn ?? defaultDueOn : picked ?? undefined;
  // On the page the controls stay out of the way until there is a todo to date.
  const shown = large || !!value;
  // While they fade out they keep what they showed.
  const held = useRef({ dueOn, moduleId: chosenModule, typed: !!parsed });
  if (shown) held.current = { dueOn, moduleId: chosenModule, typed: !!parsed };
  const view = held.current;

  // An emptied field starts over, for this todo and the next.
  const reset = () => {
    setPicked(undefined);
    setChosenModule(undefined);
  };
  const submit = () => {
    const title = (parsed?.title ?? value).trim();
    if (!title) return;
    onSubmit({ title, dueOn, moduleId: moduleId ?? (chooseModule ? chosenModule : undefined) });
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
    <div data-todo-composer className={cn("flex items-center gap-2.5 rounded-lg px-2", large ? "h-11 text-base" : "h-9 text-sm")}>
      <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <HighlightField ref={input as RefObject<HTMLInputElement | HTMLTextAreaElement | null>} value={value} highlight={parsed}
        className={cn("flex-1", large ? "leading-6" : "leading-5")} placeholder="Add a todo" aria-label="Add a todo"
        onChange={event => { setValue(event.target.value); if (!event.target.value) reset(); }} onKeyDown={onKeyDown} />
      {/* On the page each control holds its place in the rows' columns: module, date,
          then an empty menu column. Quick capture has no list to line up with, so
          its last glyph is as far in as the plus is. */}
      <div data-todo-controls inert={!shown}
        className={cn("flex shrink-0 items-center gap-2.5 transition-opacity duration-[120ms] ease-out motion-reduce:transition-none",
          large && "-mr-[5px] [&_button]:min-w-0", !shown && "opacity-0")}>
        {!large && moduleControl}
        {/* Wide enough for any date this year, so the module beside it stays put. */}
        <div className={cn("flex justify-end", large ? "min-w-22" : "min-w-26")}>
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
