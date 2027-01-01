import { replaceEqualDeep, useQuery } from "@tanstack/react-query";
import { createStore } from "@tanstack/react-store";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { MentionRef } from "./agent/mention-parts.ts";
import { call } from "./backend.ts";
import { subscribeDay } from "./day-clock.ts";
import { queryClient } from "./query-client.ts";
import { dateKey } from "./todo-date.ts";
import { isWriteAdmitted, registerFlusher } from "./write-lifecycle.ts";

export type TodoSource =
  | { type: "heading"; moduleId: string; headingId: string; label: string }
  | { type: "pdf"; documentId: string; page: number; label: string; moduleId?: string }
  | { type: "question"; moduleId: string; questionId: string; label: string };

export type Todo = {
  id: string;
  title: string;
  // What the "@Label" words in the title point to.
  mentions?: MentionRef[];
  moduleId?: string;
  source?: TodoSource;
  // The day it is planned for, which moves on when it passes.
  dueOn?: string;
  // The last day it can be done, which never moves by itself.
  deadlineOn?: string;
  createdAt: number;
  completedAt?: number;
  deleted: boolean;
};

type TodoInput = Pick<Todo, "title" | "mentions" | "moduleId" | "dueOn" | "deadlineOn" | "source">;
type GroupId = "overdue" | "today" | "upcoming" | "none" | "done";
type WireSource =
  | { type: "heading"; module_id: string; heading_id: string; label: string }
  | { type: "pdf"; document_id: string; page: number; label: string; module_id?: string }
  | { type: "question"; module_id: string; question_id: string; label: string };
type WireTodo = Pick<Todo, "id" | "title" | "deleted"> & {
  mentions?: MentionRef[] | null;
  module_id?: string;
  source?: WireSource;
  due_on?: string;
  deadline_on?: string;
  created_at: number;
  completed_at?: number;
};

function toSource(source: WireSource | undefined): TodoSource | undefined {
  switch (source?.type) {
    case "heading": {
      const { module_id, heading_id, ...rest } = source;
      return { ...rest, moduleId: module_id, headingId: heading_id };
    }
    case "pdf": {
      const { document_id, module_id, ...rest } = source;
      return { ...rest, documentId: document_id, moduleId: module_id };
    }
    case "question": {
      const { module_id, question_id, ...rest } = source;
      return { ...rest, moduleId: module_id, questionId: question_id };
    }
    default: return source;
  }
}

function toWireSource(source: TodoSource | undefined): WireSource | undefined {
  switch (source?.type) {
    case "heading": {
      const { moduleId, headingId, ...rest } = source;
      return { ...rest, module_id: moduleId, heading_id: headingId };
    }
    case "pdf": {
      const { documentId, moduleId, ...rest } = source;
      return { ...rest, document_id: documentId, module_id: moduleId };
    }
    case "question": {
      const { moduleId, questionId, ...rest } = source;
      return { ...rest, module_id: moduleId, question_id: questionId };
    }
    default: return source;
  }
}

export const todosKey = ["todos"] as const;
const empty: Todo[] = [];
const visibleTodos = (todos: Todo[]) => todos.filter(todo => !todo.deleted);

export const todosQuery = {
  queryKey: todosKey,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    // An external invalidation may arrive while optimistic changes are saving.
    while (saving) await saving;
    signal.throwIfAborted();
    const records = await call<WireTodo[]>("todos");
    return records.map(({ id, title, mentions, module_id, source, due_on, deadline_on, created_at, completed_at, deleted }) => ({
      id, title, mentions: mentions ?? undefined, moduleId: module_id, source: toSource(source), dueOn: due_on, deadlineOn: deadline_on,
      createdAt: created_at, completedAt: completed_at, deleted,
    }));
  },
};

export function useTodos(): { todos: Todo[]; isPending: boolean; error: Error | null } {
  const query = useQuery({
    ...todosQuery,
    select: visibleTodos,
  });
  return { todos: query.data ?? empty, isPending: query.isPending, error: query.error };
}

// A deadline that has come brings its todo into Today, whatever day it is planned for.
export const deadlineReached = (todo: Pick<Todo, "deadlineOn">, today: string) => !!todo.deadlineOn && todo.deadlineOn <= today;

export function groupTodos(
  todos: Todo[],
  { moduleId, today, deadlines = false }: { moduleId?: string; today: string; deadlines?: boolean },
): { id: GroupId; todos: Todo[] }[] {
  const groups: Record<GroupId, Todo[]> = { overdue: [], today: [], upcoming: [], none: [], done: [] };
  for (const todo of todos) {
    if (todo.deleted || (moduleId !== undefined && todo.moduleId !== moduleId)) continue;
    const date = todo.dueOn;
    const group = todo.completedAt != null ? "done"
      : date && date < today ? "overdue"
      : date === today || (deadlines && deadlineReached(todo, today)) ? "today"
      : date ? "upcoming" : "none";
    groups[group].push(todo);
  }
  const byDate = (a: Todo, b: Todo) => (a.dueOn ?? "").localeCompare(b.dueOn ?? "") || a.createdAt - b.createdAt;
  groups.overdue.sort(byDate);
  groups.today.sort((a, b) => a.createdAt - b.createdAt);
  groups.upcoming.sort(byDate);
  groups.none.sort((a, b) => b.createdAt - a.createdAt);
  groups.done.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  return (Object.keys(groups) as GroupId[]).filter(id => groups[id].length > 0)
    .map(id => ({ id, todos: id === "done" ? groups[id].slice(0, 100) : groups[id] }));
}

const todayKey = () => dateKey(new Date());

export function useTodoCount(deadlines: boolean): number {
  const { todos } = useTodos();
  const today = useSyncExternalStore(subscribeDay, todayKey);
  return todos.filter(todo => todo.completedAt == null
    && ((todo.dueOn && todo.dueOn <= today) || (deadlines && deadlineReached(todo, today)))).length;
}

// An open todo whose day has passed moves to today, each day, on every device.
// Each writes the same date, so devices that both move it agree.
export function useOverdueRollover() {
  const { todos, isPending } = useTodos();
  const today = useSyncExternalStore(subscribeDay, todayKey);
  useEffect(() => {
    if (isPending || !isWriteAdmitted()) return;
    for (const todo of todos) {
      if (todo.deleted || todo.completedAt != null || !todo.dueOn || todo.dueOn >= today) continue;
      enqueue({ kind: "edit", edit: { id: todo.id, change: { dueOn: today } }, record: false });
    }
  }, [todos, isPending, today]);
}

type Patch = Partial<TodoInput & Pick<Todo, "deleted" | "completedAt">>;
function toWirePatch(patch: Patch) {
  return {
    title: patch.title,
    mentions: "mentions" in patch ? patch.mentions ?? null : undefined,
    deleted: patch.deleted,
    module_id: "moduleId" in patch ? patch.moduleId ?? null : undefined,
    source: "source" in patch ? toWireSource(patch.source) ?? null : undefined,
    due_on: "dueOn" in patch ? patch.dueOn ?? null : undefined,
    deadline_on: "deadlineOn" in patch ? patch.deadlineOn ?? null : undefined,
    completed_at: "completedAt" in patch ? patch.completedAt ?? null : undefined,
  };
}

type Edit = { id: string; change: Patch; create?: Todo };
type HistoryEntry = { edit: Edit; inverse: Patch };
type History = { undo: HistoryEntry[]; redo: HistoryEntry[] };
// `record: false` keeps an edit the app made by itself out of undo.
type Action = { kind: "edit" | "undo" | "redo"; edit: Edit; failed?: () => void; record?: false };

let history: History = { undo: [], redo: [] };
let visibleHistory = history;
let base: Todo[] = [];
const pending: Action[] = [];
let saving: Promise<void> | undefined;

export const todoHistoryStore = createStore({ canUndo: false, canRedo: false });
registerFlusher("todos", async () => { while (saving) await saving; });

function dropStep(previous: History, kind: "undo" | "redo"): History {
  return { ...previous, [kind]: previous[kind].slice(0, -1) };
}

function apply(todos: Todo[], previous: History, { kind, edit, record }: Action) {
  const before = todos.find(todo => todo.id === edit.id);
  const top = kind === "edit" ? undefined : previous[kind][previous[kind].length - 1];
  if (kind !== "edit" && top?.edit !== edit) return null;

  const expected = kind === "undo" ? edit.change : kind === "redo" ? top!.inverse : undefined;
  if (kind !== "edit" && expected && (!before || Object.entries(expected).some(([field, value]) =>
    replaceEqualDeep(value, before[field as keyof Patch]) !== value,
  ))) return { todos, history: dropStep(previous, kind), write: undefined };

  const patch = kind === "undo" ? top!.inverse : edit.change;
  const todo = before ? { ...before, ...patch } : kind === "edit" ? edit.create : undefined;
  if (!todo) return null;

  let next: History;
  if (kind === "edit" && record === false) {
    next = previous;
  } else if (kind === "edit") {
    const inverse: Patch = before
      ? Object.fromEntries(Object.keys(patch).map(key => [key, before[key as keyof Patch]]))
      : { deleted: true };
    next = { undo: [...previous.undo, { edit, inverse }], redo: [] };
  } else if (kind === "undo") {
    next = { undo: previous.undo.slice(0, -1), redo: [...previous.redo, top!] };
  } else {
    next = { undo: [...previous.undo, top!], redo: previous.redo.slice(0, -1) };
  }

  const write = before ? { patch: { id: edit.id, change: toWirePatch(patch), expected: expected && toWirePatch(expected) } } : {
    todo: {
      id: todo.id, title: todo.title, mentions: todo.mentions, module_id: todo.moduleId, source: toWireSource(todo.source),
      due_on: todo.dueOn, deadline_on: todo.deadlineOn, created_at: todo.createdAt, completed_at: todo.completedAt, deleted: todo.deleted,
    } satisfies WireTodo,
  };
  return { todos: before ? todos.map(row => row.id === edit.id ? todo : row) : [...todos, todo], history: next, write };
}

function publish() {
  let todos = base;
  visibleHistory = history;
  for (const action of pending) {
    const result = apply(todos, visibleHistory, action);
    if (result) ({ todos, history: visibleHistory } = result);
  }
  queryClient.setQueryData(todosKey, todos);
  todoHistoryStore.setState(() => ({
    canUndo: visibleHistory.undo.length > 0,
    canRedo: visibleHistory.redo.length > 0,
  }));
}

function reportFailure({ kind, edit: { create } }: Action) {
  // The composer has let go of a new todo's text, so the message keeps it until
  // it is used or dismissed.
  toast.error("Could not save todo", kind === "edit" && create
    ? { duration: Infinity, closeButton: true, action: { label: "Try again", onClick: () => addTodo(create) } }
    : undefined);
}

async function drain() {
  while (pending.length) {
    const action = pending[0];
    const result = apply(base, history, action);
    if (result) {
      try {
        const applied = !result.write || await call<boolean>("save_todo", result.write);
        if (!applied && action.kind !== "edit") history = dropStep(history, action.kind);
        else ({ todos: base, history } = result);
      } catch (error) {
        console.error("Could not save todo", error);
        reportFailure(action);
        action.failed?.();
      }
    }
    pending.shift();
    publish();
  }
}

export async function refreshTodos() {
  const filters = { queryKey: todosKey, exact: true };
  const cancelled = queryClient.cancelQueries(filters);
  if (pending.length) publish();
  await cancelled;
  await queryClient.invalidateQueries(filters);
}

export async function forgetModuleTodos(moduleId: string) {
  const filters = { queryKey: todosKey, exact: true };
  await queryClient.cancelQueries(filters);
  const keep = ({ edit }: HistoryEntry) => edit.create?.moduleId !== moduleId;
  history = { undo: history.undo.filter(keep), redo: history.redo.filter(keep) };
  base = (queryClient.getQueryData<Todo[]>(todosKey) ?? empty).filter(todo => todo.moduleId !== moduleId);
  publish();
  await queryClient.invalidateQueries(filters);
}

function enqueue(action: Action): boolean {
  if (!isWriteAdmitted()) {
    reportFailure(action);
    return false;
  }
  if (!pending.length) {
    base = queryClient.getQueryData<Todo[]>(todosKey) ?? empty;
    void queryClient.cancelQueries({ queryKey: todosKey, exact: true });
  }
  pending.push(action);
  publish();
  startSaving();
  return true;
}

function startSaving() {
  saving ??= Promise.resolve().then(drain).finally(() => {
    saving = undefined;
    if (pending.length) startSaving();
    else void queryClient.invalidateQueries({ queryKey: todosKey });
  });
}

export function addTodo(input: TodoInput): Todo {
  const todo = { ...input, id: crypto.randomUUID(), createdAt: Date.now(), deleted: false };
  enqueue({ kind: "edit", edit: { id: todo.id, create: todo, change: { deleted: false } } });
  return todo;
}

// The todo as it stands now, which the page may not have drawn yet.
export function latestTodo(id: string): Todo | undefined {
  return queryClient.getQueryData<Todo[]>(todosKey)?.find(todo => todo.id === id && !todo.deleted);
}

function editTodo(id: string, change: Patch, failed?: () => void): Edit | undefined {
  if (!latestTodo(id)) return;
  const edit = { id, change };
  return enqueue({ kind: "edit", edit, failed }) ? edit : undefined;
}

export function updateTodo(id: string, patch: Partial<TodoInput>): void { editTodo(id, patch); }
export function completeTodo(id: string, done: boolean): void { editTodo(id, { completedAt: done ? Date.now() : undefined }); }
// Returns an undo of this deletion alone, which does nothing once it is no longer
// the latest change. `failed` runs if the deletion could not be saved.
export function deleteTodo(id: string, failed?: () => void): (() => void) | undefined {
  const edit = editTodo(id, { deleted: true }, failed);
  return edit && (() => { if (visibleHistory.undo[visibleHistory.undo.length - 1]?.edit === edit) step("undo"); });
}

function step(kind: "undo" | "redo"): boolean {
  const edit = visibleHistory[kind][visibleHistory[kind].length - 1]?.edit;
  return !!edit && enqueue({ kind, edit });
}

export function undoTodo(): boolean { return step("undo"); }
export function redoTodo(): boolean { return step("redo"); }
