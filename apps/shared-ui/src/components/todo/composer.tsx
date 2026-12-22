import { Calendar, Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useModules } from "@/lib/modules";
import { formatDueLong, parseTrailingDate } from "@/lib/todo-date";
import { cn } from "@/lib/utils";
import { DateControl } from "./date-control";
import { HighlightField } from "./highlight-field";
import { ModuleControl } from "./module-control";

export type ComposedTodo = { title: string; dueOn?: string; moduleId?: string };

// Where the page's add controls sit, among the app header's actions.
export const TODO_ACTIONS_SLOT = "todo-actions-slot";

// The add row, shared by the page and quick capture. The page's controls sit in
// the app header and the row only shows their values. Quick capture floats over
// other pages, so it holds its own.
export function TodoComposer({ today, moduleId, chooseModule = false, large = false, initialTitle = "", inputRef, onSubmit, onArrowDown }: {
  today: Date;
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
  const [header, setHeader] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setHeader(large ? null : document.getElementById(TODO_ACTIONS_SLOT)), [large]);
  const { data: modules = [] } = useModules();
  const chosen = modules.find(module => module.id === chosenModule);
  const parsed = picked === undefined ? parseTrailingDate(value, today) : null;
  const dueOn = picked === undefined ? parsed?.dueOn : picked ?? undefined;

  const submit = () => {
    const title = (parsed?.title ?? value).trim();
    if (!title) return;
    onSubmit({ title, dueOn, moduleId: moduleId ?? (chooseModule ? chosenModule : undefined) });
    setValue("");
    setPicked(undefined);
    setChosenModule(undefined);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); submit(); }
    else if (event.key === "ArrowDown" && onArrowDown) { event.preventDefault(); onArrowDown(); }
  };

  const date = { value: dueOn, today, open: dateOpen, onOpenChange: setDateOpen, onChange: setPicked, finalFocus: input };
  const module = { value: chosenModule, onChange: setChosenModule, finalFocus: input };

  return (
    <div data-todo-composer className={cn("flex items-center gap-2.5 rounded-lg px-2", large ? "h-11 text-base" : "h-9 text-sm")}>
      <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <HighlightField ref={input as RefObject<HTMLInputElement | HTMLTextAreaElement | null>} value={value} highlight={parsed}
        className={cn("flex-1", large ? "leading-6" : "leading-5")} placeholder="Add a todo" aria-label="Add a todo"
        onChange={event => setValue(event.target.value)} onKeyDown={onKeyDown} />
      {large ? (
        // Its last glyph is as far in as the plus is.
        <div className="-mr-[5px] flex shrink-0 items-center gap-2.5 [&_button]:min-w-0">
          <div className="flex min-w-22 justify-end">
            <DateControl {...date} className={cn(parsed && "text-control-accent")}>
              {dueOn ? <><Calendar className="size-3.5" />{formatDueLong(dueOn, today)}</> : undefined}
            </DateControl>
          </div>
          {chooseModule && <ModuleControl {...module} />}
        </div>
      ) : (
        <>
          {chosen && <span data-todo-module className="max-w-40 shrink-0 truncate text-xs text-muted-foreground">{chosen.name || "Untitled module"}</span>}
          {/* The rows' date column, then their menu column. It stays when empty,
              so a recognised date does not narrow the field being typed in. */}
          <span data-todo-date className={cn("flex min-w-20 shrink-0 justify-end pr-[5px] text-xs tabular-nums", parsed ? "text-control-accent" : "text-muted-foreground")}>
            {dueOn && formatDueLong(dueOn, today)}
          </span>
          <span className="w-6 shrink-0" />
          {header && createPortal(
            <div className="flex items-center gap-1">
              <DateControl {...date} header />
              {chooseModule && <ModuleControl {...module} header />}
            </div>, header)}
        </>
      )}
    </div>
  );
}
