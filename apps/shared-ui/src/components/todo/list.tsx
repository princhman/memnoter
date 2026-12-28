import { Link, useRouter } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useSelector } from "@tanstack/react-store";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import { capabilities } from "@/lib/backend";
import { useModules } from "@/lib/modules";
import { useNativeHistory } from "@/lib/native-history";
import { acceptsAppShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import { appStore } from "@/lib/store";
import { dateKey } from "@/lib/todo-date";
import { useTodoSources } from "@/lib/todo-source";
import { deadlineReached, groupTodos, latestTodo, type Todo } from "@/lib/todos";
import { cn } from "@/lib/utils";
import { todoActions } from "./actions";
import { dueShort } from "./due-label";
import { Collapse } from "./collapse";
import { liveRow, TodoRow, type RowActions } from "./row";
import { usePresence } from "./use-presence";

// Checked rows stay put until this long after the last click, so that the next
// checkbox never moves from under the pointer.
const SETTLE_MS = 1500;

type Group = ReturnType<typeof groupTodos>[number]["id"];
type Entry = { key: string } & ({ kind: "header"; group: Group } | { kind: "row"; group: Group; todo: Todo } | { kind: "empty" });

const labels: Record<Group, string> = { overdue: "Overdue", today: "Today", upcoming: "Upcoming", none: "No date", done: "Done" };

type Editing = { id: string; caret?: number; place: Pick<Todo, "completedAt" | "dueOn" | "deadlineOn" | "moduleId"> };

const noModules: never[] = [];

// A long list draws this many rows at once and the rest right after, so neither
// the page nor a click waits for all of them.
const STEP = 40;
// Past this many rows, those off screen are not painted. Shorter lists keep
// exact heights for every row.
const LONG = 200;

type Drawn = { values: unknown[]; element: ReactElement };

// Where each visit to the page was left, for Back.
const visits = new Map<string, { top: number; done: boolean }>();

function visitKey({ state, href }: ReturnType<typeof useRouter>["history"]["location"]) {
  return (state as { __TSR_key?: string }).__TSR_key ?? href;
}

function isTyping() {
  return !!document.activeElement?.closest("input, textarea, [contenteditable='true'], [role='dialog']");
}

function liveRows(root: HTMLElement | null) {
  return Array.from(root?.querySelectorAll<HTMLElement>("[data-todo-row]") ?? []).filter(row => !row.closest("[data-leaving]"));
}

export function TodoList({ todos, moduleId, onlyToday = false, day, composer }: {
  todos: Todo[];
  moduleId?: string;
  // Only what is due today, overdue included, as one group.
  onlyToday?: boolean;
  day: number;
  composer: RefObject<HTMLInputElement | null>;
}) {
  const router = useRouter();
  const [visit] = useState(() => visitKey(router.history.location));
  const root = useRef<HTMLDivElement>(null);
  const [doneOpen, setDoneOpen] = useState(() => visits.get(visit)?.done ?? false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [selected, setSelected] = useState<string>();
  // Toggled rows, with the completion time they are still grouped by.
  const [held, setHeld] = useState<ReadonlyMap<string, number | undefined>>(new Map());
  // Checked rows settle a moment after the last click, but never under an editor.
  useEffect(() => {
    if (!held.size || editing) return;
    const timer = window.setTimeout(() => setHeld(new Map()), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [held, !editing]);
  const { data: modules = noModules } = useModules();
  const sourceOf = useTodoSources(todos);
  const deadlines = useSelector(appStore, state => state.todoDeadlines);

  // Midnight must not move the row being edited.
  const frozenDay = useRef(day);
  if (!editing) frozenDay.current = day;
  const today = useMemo(() => new Date(frozenDay.current), [frozenDay.current]);

  const entries = useMemo(() => {
    const byId = new Map(todos.map(todo => [todo.id, todo]));
    // The row being edited stays where it was, whatever a sync brings.
    const grouped = todos.map(todo => todo.id === editing?.id ? { ...todo, ...editing.place }
      : held.has(todo.id) ? { ...todo, completedAt: held.get(todo.id) } : todo);
    const all = groupTodos(grouped, { moduleId, today: dateKey(today), deadlines });
    const groups = onlyToday
      ? [{ id: "today" as const, todos: all.filter(group => group.id === "overdue" || group.id === "today").flatMap(group => group.todos) }]
          .filter(group => group.todos.length)
      : all;
    const entries: Entry[] = [];
    const add = ({ id, todos }: (typeof groups)[number]) => {
      entries.push({ key: id, kind: "header", group: id });
      if (id === "done" && !doneOpen) return;
      for (const todo of todos) entries.push({ key: `${id}:${todo.id}`, kind: "row", group: id, todo: byId.get(todo.id)! });
    };
    groups.filter(group => group.id !== "done").forEach(add);
    if (!entries.length) entries.push({ key: "empty", kind: "empty" });
    groups.filter(group => group.id === "done").forEach(add);
    return entries;
  }, [todos, held, editing, moduleId, onlyToday, today, doneOpen, deadlines]);
  const [shown, removeShown] = usePresence(entries);
  // Back returns to where the list was, so it draws that far, and a window past
  // it, at once.
  const [limit, setLimit] = useState(() => {
    const top = visits.get(visit)?.top;
    return STEP + (top ? Math.ceil((top + window.innerHeight) / 36) : 0);
  });
  useEffect(() => {
    if (limit === Infinity) return;
    const timer = window.setTimeout(() => setLimit(limit < shown.length ? limit + STEP : Infinity));
    return () => window.clearTimeout(timer);
  }, [limit]);
  // An unchanged row keeps its element, which React skips without looking into.
  const drawn = useRef(new Map<string, Drawn>());
  // Until it is gone for good: a removed row stays in `shown` while it leaves.
  useEffect(() => {
    const keys = new Set(shown.map(entry => entry.key));
    for (const key of drawn.current.keys()) if (!keys.has(key)) drawn.current.delete(key);
  }, [shown]);

  const rowIds = entries.flatMap(entry => entry.kind === "row" ? [entry.todo.id] : []);
  const current = selected && rowIds.includes(selected) ? selected : rowIds[0];

  // A todo deleted elsewhere takes its editor with it.
  useEffect(() => {
    if (editing && !rowIds.includes(editing.id)) setEditing(null);
  }, [entries, editing]);

  // Focus follows a row into another group, or moves on when it is gone.
  useLayoutEffect(() => {
    const leaving = document.activeElement?.closest<HTMLElement>("[data-leaving] [data-todo-row]");
    if (!leaving) return;
    const all = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-todo-row]") ?? []);
    const next = liveRow(leaving.dataset.todoRow!)
      ?? all.slice(all.indexOf(leaving) + 1).find(row => !row.closest("[data-leaving]"))
      ?? liveRows(root.current).slice(-1)[0] ?? composer.current;
    next?.focus({ preventScroll: true });
  }, [shown]);

  const latest = useRef({ todos, held, sourceOf });
  latest.current = { todos, held, sourceOf };
  const actions = useMemo<RowActions>(() => {
    const neighbour = (id: string) => {
      const rows = liveRows(root.current);
      const index = rows.findIndex(row => row.dataset.todoRow === id);
      return rows[index + 1] ?? rows[index - 1] ?? composer.current;
    };
    return {
      toggle(id) {
        // Not the row's copy: a second click can arrive before it is drawn again.
        const todo = latestTodo(id);
        if (!todo) return;
        const done = todo.completedAt == null;
        const focused = document.activeElement === liveRow(id);
        // Always a new map, so each click starts the wait again.
        setHeld(map => new Map(map).set(id, map.has(id) ? map.get(id) : todo.completedAt));
        todoActions.complete(id, done);
        if (done && focused) neighbour(id)?.focus();
      },
      remove(todo) {
        const next = neighbour(todo.id);
        todoActions.remove(todo.id);
        // After a menu that asked for the deletion has let go of focus.
        window.setTimeout(() => next?.focus());
      },
      open: todo => latest.current.sourceOf(todo)?.open?.(),
      edit(id, caret) {
        const { todos, held } = latest.current;
        const todo = todos.find(todo => todo.id === id);
        if (!todo) return;
        const { dueOn, deadlineOn, moduleId } = todo;
        setEditing({ id, caret, place: { dueOn, deadlineOn, moduleId, completedAt: held.has(id) ? held.get(id) : todo.completedAt } });
      },
      stopEditing(focus) {
        setEditing(editing => {
          if (focus && editing) queueMicrotask(() => liveRow(editing.id)?.focus({ preventScroll: true }));
          return null;
        });
      },
      move(from, step) {
        const rows = liveRows(root.current);
        const index = rows.indexOf(from);
        if (step < 0 && index === 0) composer.current?.focus();
        else rows[index + step]?.focus();
      },
      select: setSelected,
    };
  }, []);

  useNativeHistory({ enabled: () => !isTyping(), undo: todoActions.undo, redo: todoActions.redo }, true);
  useEffect(() => {
    // Only macOS has a menu that sends undo and redo; elsewhere the keys do.
    if (capabilities.nativeMenu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const undo = matchesShortcut(event, action("history.undo").keys);
      if (!undo && !matchesShortcut(event, action("history.redo").keys)) return;
      if (!acceptsAppShortcut(event)) return;
      event.preventDefault();
      if (undo) todoActions.undo();
      else todoActions.redo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Where Back is still scrolling to, and where that last left the list. A list
  // not yet that tall clamps the position, which is never remembered.
  const target = useRef(visits.get(visit)?.top);
  const placed = useRef(0);
  useLayoutEffect(() => {
    const scroller = root.current?.closest("main");
    if (!scroller) return;
    scroller.scrollTop = visits.get(visit)?.top ?? 0;
    placed.current = scroller.scrollTop;
    const remember = () => {
      if (target.current !== undefined) {
        // Moving away from where the list was left, by any means, ends the wait.
        if (Math.abs(scroller.scrollTop - placed.current) <= 1) return;
        target.current = undefined;
      }
      // A source can resize the shared scroller before this list unmounts.
      if (visitKey(router.history.location) !== visit) return;
      visits.set(visit, { done: visits.get(visit)?.done ?? false, top: scroller.scrollTop });
    };
    scroller.addEventListener("scroll", remember, { passive: true });
    return () => scroller.removeEventListener("scroll", remember);
  }, [router, visit]);
  // Tries again whenever the list changes size. Once every row is drawn and it
  // has stopped growing, what is there is all there is.
  useLayoutEffect(() => {
    const list = root.current;
    const scroller = list?.closest("main");
    if (!list || !scroller || target.current === undefined) return;
    let timer: number | undefined;
    const resized = new ResizeObserver(() => {
      window.clearTimeout(timer);
      if (target.current === undefined) return;
      scroller.scrollTop = target.current;
      placed.current = scroller.scrollTop;
      if (placed.current >= target.current - 1) target.current = undefined;
      else if (limit === Infinity) timer = window.setTimeout(() => { target.current = undefined; }, 1000);
    });
    resized.observe(list);
    return () => { resized.disconnect(); window.clearTimeout(timer); };
  }, [limit]);

  const toggleDone = () => {
    visits.set(visit, { top: visits.get(visit)?.top ?? 0, done: !doneOpen });
    setDoneOpen(!doneOpen);
  };

  const todayKey = dateKey(today);
  // In Today for its deadline, a row still says which later day it is planned for.
  const plannedLater = (todo: Todo) => deadlines && deadlineReached(todo, todayKey) && !!todo.dueOn && todo.dueOn > todayKey;
  const hidesDate = (todo: Todo, group: Group) => group === "today" && !(todo.dueOn && todo.dueOn < todayKey) && !plannedLater(todo);

  // The date column is as wide as the widest date in the list, drawn or not. The add
  // row lines up with it, so the page around both holds the width.
  const dates = useRef<HTMLDivElement>(null);
  const dateLabels = deadlines ? [...new Set(entries.flatMap(entry =>
    entry.kind === "row" && entry.todo.dueOn && !hidesDate(entry.todo, entry.group) ? [dueShort(entry.todo.dueOn, today)] : []))] : [];
  useLayoutEffect(() => {
    const page = root.current?.parentElement;
    if (!deadlines || !page || !dates.current) return;
    const measure = () => page.style.setProperty("--todo-date-width", `${dates.current!.getBoundingClientRect().width}px`);
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(dates.current);
    return () => { resized.disconnect(); page.style.removeProperty("--todo-date-width"); };
  }, [deadlines]);

  return (
    <div ref={root} data-long={rowIds.length > LONG || undefined} className="group/list relative">
      {deadlines && (
        <div ref={dates} aria-hidden="true" className="pointer-events-none invisible absolute top-0 right-0 grid h-0 min-w-6 overflow-hidden border border-transparent px-1 text-xs whitespace-nowrap tabular-nums">
          {dateLabels.map(label => <span key={label}>{label}</span>)}
        </div>
      )}
      {shown.slice(0, limit).map(entry => {
        if (entry.kind === "row") {
          const { todo, group, entering, leaving, key } = entry;
          const source = sourceOf(todo);
          const editable = !leaving && editing?.id === todo.id;
          const caret = editable ? editing.caret : undefined;
          const selected = !leaving && current === todo.id;
          const canOpen = !!source?.open;
          // Everything the row is drawn from.
          const overdue = !!todo.dueOn && todo.dueOn < todayKey;
          const deadlineMissed = !!todo.deadlineOn && todo.deadlineOn < todayKey;
          const hideDate = hidesDate(todo, group);
          const values = [todo, group, overdue, deadlines, deadlineMissed, hideDate, entering, leaving, today, moduleId, modules, source?.label, source?.fullLabel, source?.icon, canOpen, editable, caret, selected];
          const last = drawn.current.get(key);
          if (last && values.every((value, index) => value === last.values[index])) return last.element;
          const element = (
            <Collapse key={key} entering={entering} leaving={leaving} onExited={() => removeShown(key)}>
              <TodoRow todo={todo} today={today} overdue={overdue} deadlines={deadlines} deadlineMissed={deadlineMissed} hideDate={hideDate}
                showModule={!moduleId} modules={modules} sourceLabel={source?.label} sourceFullLabel={source?.fullLabel} sourceIcon={source?.icon} canOpen={canOpen}
                editing={editable} caret={caret} current={selected} actions={actions} />
            </Collapse>
          );
          drawn.current.set(key, { values, element });
          return element;
        }
        return (
          <Collapse key={entry.key} entering={entry.entering} leaving={entry.leaving} onExited={() => removeShown(entry.key)}>
          {entry.kind === "header" ? (
            <h2 className="flex h-10 items-end px-2 pb-1 text-xs font-medium text-muted-foreground">
              {entry.group === "done"
                ? <button type="button" aria-expanded={doneOpen} onClick={toggleDone}
                    className="flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                    {labels.done}<ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform duration-150 motion-reduce:transition-none", doneOpen && "rotate-90")} />
                  </button>
                : entry.group === "today" && !onlyToday
                  ? <Link to="/todo" search={{ ...moduleId ? { module: moduleId } : {}, view: "today" }}
                      className="rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                      {labels.today}
                    </Link>
                  : labels[entry.group]}
            </h2>
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground">Nothing to do</p>
          )}
          </Collapse>
        );
      })}
    </div>
  );
}
