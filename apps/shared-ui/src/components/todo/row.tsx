import { BookOpen, Calendar, FileQuestionMark, Ellipsis, FileText, Flag, NotebookText, Pencil, Trash2, Unlink } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { isComposingKey } from "@/lib/shortcuts";
import { MentionLink } from "@/components/mentions";
import { parseTrailingDate } from "@/lib/todo-date";
import { titleParts, withoutMentions, type TodoText } from "@/lib/todo-mentions";
import type { TodoSourceView } from "@/lib/todo-source";
import type { Todo } from "@/lib/todos";
import type { Module } from "@/lib/types";
import { cn } from "@/lib/utils";
import { todoActions } from "./actions";
import { CheckCircle } from "./check-circle";
import { DateControl } from "./date-control";
import { dueShort } from "./due-label";
import { TodoField } from "./field";

export const sourceIcons = { heading: NotebookText, pdf: FileText, question: FileQuestionMark };

export type RowActions = {
  toggle: (id: string) => void;
  remove: (todo: Todo) => void;
  open: (todo: Todo) => void;
  edit: (id: string, caret?: number) => void;
  // Ends editing; `focus` returns the keyboard to the row.
  stopEditing: (focus: boolean) => void;
  move: (from: HTMLElement, step: 1 | -1) => void;
  select: (id: string) => void;
};

type Props = {
  todo: Todo;
  today: Date;
  overdue: boolean;
  deadlines: boolean;
  deadlineMissed: boolean;
  // The group already says the date.
  hideDate: boolean;
  showModule: boolean;
  modules: Module[];
  // The source as plain values, so an unchanged row is not drawn again.
  sourceLabel?: string;
  sourceFullLabel?: string;
  sourceIcon?: TodoSourceView["icon"];
  canOpen: boolean;
  editing: boolean;
  caret?: number;
  current: boolean;
  actions: RowActions;
};

// The row showing a todo now, not one that is on its way out.
export function liveRow(id: string) {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-todo-row]"))
    .find(element => element.dataset.todoRow === id && !element.closest("[data-leaving]")) ?? null;
}

const titleClass = "min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] leading-5";

// Shown only while the row is in use, or always on touch.
const quietClass = "opacity-0 group-hover/todo:opacity-100 group-focus-visible/todo:opacity-100 group-has-[:focus-visible]/todo:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100";

export const TodoRow = memo(function TodoRow({ todo, today, overdue, deadlines, deadlineMissed, hideDate, showModule, modules, sourceLabel, sourceFullLabel, sourceIcon, canOpen, editing, caret, current, actions }: Props) {
  const checked = todo.completedAt != null;
  const module = modules.find(item => item.id === todo.moduleId);
  // The row may have moved to another group by the time a popup closes.
  const row = () => liveRow(todo.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  // Set by "Date" or "Deadline" in a menu; the picker opens once that menu has closed.
  const pickerNext = useRef<((open: boolean) => void) | null>(null);
  const menuClosed = (open: boolean) => {
    if (open || !pickerNext.current) return;
    const show = pickerNext.current;
    pickerNext.current = null;
    show(true);
  };
  // A menu that opens the picker or the editor must not take focus back.
  const takesFocus = useRef(false);
  const menuFocus = () => {
    if (!takesFocus.current) return true;
    takesFocus.current = false;
    return false;
  };

  const items = (
    <>
      <DropdownMenuItem onClick={() => { takesFocus.current = true; actions.edit(todo.id); }}><Pencil />Edit</DropdownMenuItem>
      <DropdownMenuItem onClick={() => { takesFocus.current = true; pickerNext.current = setDateOpen; }}><Calendar />Date</DropdownMenuItem>
      {deadlines && <DropdownMenuItem onClick={() => { takesFocus.current = true; pickerNext.current = setDeadlineOpen; }}><Flag />Deadline</DropdownMenuItem>}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><BookOpen />Module</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup value={todo.moduleId ?? ""} onValueChange={next => todoActions.update(todo.id, { moduleId: next || undefined })}>
            <DropdownMenuRadioItem value="" closeOnClick>No module</DropdownMenuRadioItem>
            {modules.map(item => <DropdownMenuRadioItem key={item.id} value={item.id} closeOnClick>{item.name || "Untitled module"}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {todo.source && <DropdownMenuItem onClick={() => todoActions.update(todo.id, { source: undefined })}><Unlink />Remove link</DropdownMenuItem>}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => { takesFocus.current = true; actions.remove(todo); }}><Trash2 />Delete</DropdownMenuItem>
    </>
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      setMenuOpen(true);
      return;
    }
    if (isComposingKey(event.nativeEvent) || event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
    const run: Record<string, (() => void) | undefined> = {
      ArrowDown: () => actions.move(event.currentTarget, 1),
      ArrowUp: () => actions.move(event.currentTarget, -1),
      " ": () => actions.toggle(todo.id),
      Enter: () => actions.edit(todo.id),
      d: () => setDateOpen(true),
      D: () => setDateOpen(true),
      o: canOpen ? () => actions.open(todo) : undefined,
      O: canOpen ? () => actions.open(todo) : undefined,
      Delete: () => actions.remove(todo),
      Backspace: () => actions.remove(todo),
    };
    const action = run[event.key];
    if (!action) return;
    event.preventDefault();
    if (!event.repeat || event.key.startsWith("Arrow")) action();
  };

  const startEditing = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest(".mention-chip")) return;
    // Put the caret where the title was clicked.
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const inside = range && event.currentTarget.contains(range.startContainer);
    // Beside a mention the offset counts from the start of that stretch of text.
    const at = inside ? range.startContainer.parentElement?.closest<HTMLElement>("[data-at]")?.dataset.at ?? 0 : undefined;
    actions.edit(todo.id, inside ? Number(at) + range.startOffset : undefined);
  };

  // Anywhere on the row but its buttons and links edits the title. Clicks in the
  // row's menus and pickers bubble here through their portals, so those are skipped.
  const editFromRow = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (editing || event.button !== 0 || !event.currentTarget.contains(target) || target.closest("button, a, input, textarea, [data-todo-title]")) return;
    actions.edit(todo.id);
  };

  const hasSource = !!sourceIcon;
  const moduleName = showModule && !hasSource && module ? module.name || "Untitled module" : undefined;
  const meta = hasSource || !!moduleName;

  return (
    <ContextMenu onOpenChangeComplete={menuClosed}>
      <ContextMenuTrigger render={
        <div data-todo-row={todo.id} role="group" aria-label={todo.title} tabIndex={current ? 0 : -1}
          onKeyDown={onKeyDown} onFocus={() => actions.select(todo.id)} onClick={editFromRow}
          className="group/todo flex items-start gap-2.5 rounded-lg px-2 py-2 text-sm outline-none group-data-long/list:[contain-intrinsic-block-size:auto_20px] group-data-long/list:[content-visibility:auto] hover:bg-(--ghost-hover) focus-visible:bg-muted has-[[data-popup-open]]:bg-(--ghost-hover) data-popup-open:bg-(--ghost-hover)" />
      }>
        <button type="button" role="checkbox" aria-checked={checked} aria-label={`Complete ${todo.title}`} tabIndex={-1}
          onClick={() => actions.toggle(todo.id)}
          className="group/check relative mt-0.5 flex size-4 shrink-0 rounded-full outline-none after:absolute after:-inset-2 focus-visible:outline-2 focus-visible:outline-ring">
          <CheckCircle checked={checked} />
        </button>
        <div className="@container min-w-0 flex-1">
          <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5",
            meta ? "@lg:grid-cols-[minmax(0,max-content)_minmax(6rem,1fr)_auto]" : "@lg:grid-cols-[minmax(0,1fr)_auto]")}>
            {editing
              ? <TitleEditor todo={todo} today={today} caret={caret} onClose={actions.stopEditing} />
              : <div data-todo-title onClick={startEditing}
                  className={cn(titleClass, "cursor-text transition-colors duration-150 decoration-muted-foreground", checked && "text-muted-foreground line-through")}>
                  <Title todo={todo} />
                </div>}
            {meta && (
              <div className="col-start-1 row-start-2 flex min-w-0 max-w-full text-xs leading-5 text-muted-foreground @lg:col-start-2 @lg:row-start-1 @lg:justify-self-end @lg:pl-1.5">
                {hasSource
                  ? <IconTooltip label={sourceFullLabel ?? ""} disabled={!sourceFullLabel}>
                      <button type="button" tabIndex={-1} disabled={!canOpen} onClick={() => actions.open(todo)}
                        className="flex min-w-0 items-center rounded-sm outline-none enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60">
                        <span className="truncate">{sourceLabel}</span>
                      </button>
                    </IconTooltip>
                  : <Link to="/$moduleId" params={{ moduleId: module!.id }} tabIndex={-1}
                      className="min-w-0 truncate rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                      {moduleName}
                    </Link>}
              </div>
            )}
            <div className={cn("col-start-2 row-start-1 -my-0.5 flex justify-end", meta && "@lg:col-start-3",
              deadlines && "@lg:gap-1",
              // What is shown ends at the right edge: the date with the deadline beside it, or under
              // it in a narrow list, or the deadline alone, with the hidden date button before it.
              deadlines && todo.deadlineOn && (todo.dueOn && !hideDate
                ? "row-span-2 flex-col-reverse items-end justify-end @lg:row-span-1 @lg:flex-row @lg:items-start" : "flex-row-reverse justify-start"))}>
              {deadlines && (
                <DateControl kind="deadline" value={todo.deadlineOn} today={today} open={deadlineOpen} onOpenChange={setDeadlineOpen} tabIndex={-1} finalFocus={row}
                  onChange={deadlineOn => todoActions.update(todo.id, { deadlineOn: deadlineOn ?? undefined })}
                  className={cn("tabular-nums", deadlineMissed && !checked && "text-destructive hover:text-destructive aria-expanded:text-destructive",
                    !todo.deadlineOn && quietClass)}>
                  {todo.deadlineOn ? <><Flag className="size-3.5" />{dueShort(todo.deadlineOn, today)}</> : undefined}
                </DateControl>
              )}
              <DateControl value={todo.dueOn} today={today} open={dateOpen} onOpenChange={setDateOpen} tabIndex={-1} finalFocus={row}
                onChange={dueOn => todoActions.update(todo.id, { dueOn: dueOn ?? undefined })}
                className={cn("tabular-nums", overdue && !checked && "text-destructive hover:text-destructive aria-expanded:text-destructive",
                  (hideDate || !todo.dueOn) && quietClass)}>
                {todo.dueOn && !hideDate ? dueShort(todo.dueOn, today) : undefined}
              </DateControl>
            </div>
          </div>
        </div>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} onOpenChangeComplete={menuClosed}>
          <DropdownMenuTrigger render={
            <Button variant="ghost" size="icon-xs" tabIndex={-1} aria-label={`Actions for ${todo.title}`}
              className="-my-0.5 text-muted-foreground opacity-0 group-hover/todo:opacity-100 group-focus-visible/todo:opacity-100 group-has-[:focus-visible]/todo:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100">
              <Ellipsis className="size-3.5" />
            </Button>
          } />
          <DropdownMenuContent align="end" finalFocus={() => menuFocus() ? row() : false}>{items}</DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={() => menuFocus() ? row() : false}>{items}</ContextMenuContent>
    </ContextMenu>
  );
});

// The title as it reads, with its mentions as links.
function Title({ todo }: { todo: Todo }) {
  const parts = titleParts(todo.title, todo.mentions);
  if (!parts.some(part => part.mention)) return todo.title;
  return parts.map(part => part.mention
    ? <span key={part.at} className="mention-chip"><MentionLink inline tabIndex={-1} target={part.mention.target} fallback={part.mention.label} /></span>
    : <span key={part.at} data-at={part.at}>{part.text}</span>);
}

// The title as a field: the same text in the same box, so nothing moves.
function TitleEditor({ todo, today, caret, onClose }: {
  todo: Todo;
  today: Date;
  caret?: number;
  onClose: (focus: boolean) => void;
}) {
  // The title when editing began. Another device may rename it meanwhile, and an
  // untouched field must not write the old name back.
  const [original] = useState<TodoText>(() => ({ title: todo.title, mentions: titleParts(todo.title, todo.mentions).flatMap(part => part.mention ?? []) }));
  const [value, setValue] = useState(original);
  // The latest text, which a blur may need before the next render.
  const latest = useRef(value);
  // Set once the text is dealt with: what follows, a blur or an unmount, writes nothing.
  const done = useRef(false);
  const read = (next: TodoText) => {
    const changed = next.title !== original.title || JSON.stringify(next.mentions) !== JSON.stringify(original.mentions);
    // A date phrase the title already had was kept on purpose.
    return { changed, parsed: changed ? parseTrailingDate(withoutMentions(next), today, next.title) : null };
  };

  const save = () => {
    const next = latest.current;
    const { changed, parsed } = read(next);
    if (done.current || !changed) return;
    done.current = true;
    const title = (parsed?.title ?? next.title).trim();
    if (!title) return;
    const mentions = next.mentions.length ? next.mentions : undefined;
    todoActions.update(todo.id, { title, ...(mentions || original.mentions.length ? { mentions } : {}), ...(parsed ? { dueOn: parsed.dueOn } : {}) });
  };
  // Leaving the page with the field open keeps what was typed.
  const latestSave = useRef(save);
  latestSave.current = save;
  useLayoutEffect(() => () => latestSave.current(), []);
  const close = (focus: boolean, keep: boolean) => {
    if (done.current) return;
    if (keep) save();
    done.current = true;
    onClose(focus);
  };

  return (
    // The row's own keys stay out of the field.
    <div className={titleClass} onKeyDown={event => event.stopPropagation()}>
      <TodoField multiline value={value} highlight={read(value).parsed} moduleId={todo.moduleId} label="Title"
        autoFocusAt={caret ?? original.title.length}
        onChange={next => { latest.current = next; setValue(next); }}
        onBlur={() => close(false, true)}
        onKeyDown={event => {
          if (event.key === "Enter") close(true, true);
          else if (event.key === "Escape") close(true, false);
          else return false;
          return true;
        }} />
    </div>
  );
}
