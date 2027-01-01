import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { QueryObserver } from "@tanstack/react-query";
import { toast } from "sonner";
import { dateKey, formatDue, formatDueLong, parseTrailingDate } from "../src/lib/todo-date.ts";
import { queryClient } from "../src/lib/query-client.ts";
import { exclusiveWrite } from "../src/lib/write-lifecycle.ts";
import { addTodo, completeTodo, deleteTodo, groupTodos, redoTodo, refreshTodos, todoHistoryStore, todosKey, undoTodo, updateTodo } from "../src/lib/todos.ts";

test("parses only valid trailing dates and keeps local calendar semantics", () => {
  const now = new Date(2026, 11, 21, 14, 30);
  const numeric = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "numeric" })
    .formatToParts(now).find(part => part.type === "day" || part.type === "month").type === "month" ? "12/26" : "26/12";
  const cases = [
    ["today", "2026-12-21"], ["TOD", "2026-12-21"], ["tonight", "2026-12-21"],
    ["tomorrow", "2026-12-22"], ["tmrw", "2026-12-22"], ["tmr", "2026-12-22"],
    ["Monday", "2026-12-28"], ["Sun", "2026-12-27"], ["next mon", "2026-12-28"],
    ["next week", "2026-12-28"], ["in 3 days", "2026-12-24"], ["in 3d", "2026-12-24"],
    ["in 2w", "2027-01-04"], ["by 3d", "2026-12-24"], ["BY 2w", "2027-01-04"],
    ["sat", "2026-12-26"], ["by SAT", "2026-12-26"], ["on SAT", "2026-12-26"],
    ["due SAT", "2026-12-26"], ["next SAT", "2027-01-02"], ["26 dec", "2026-12-26"], ["Dec 26", "2026-12-26"],
    [numeric, "2026-12-26"], ["on 2027-01-05", "2027-01-05"], ["4 dec", "2027-12-04"],
    ["due 29 Feb", "2028-02-29"], ["by   next mon", "2026-12-28"],
  ];
  for (const [phrase, dueOn] of cases) {
    const text = `  Read proofs ${phrase}  `;
    assert.deepEqual(parseTrailingDate(text, now), { start: 14, end: 14 + phrase.length, title: "Read proofs", dueOn }, phrase);
  }
  for (const text of [
    "today", "by today", "Proofs may", "Proofs mar", "Review 31 Apr", "Read 2026-12-20", "Sat on it later", "Read 2027-02-29",
    "Print the model in 3D", "Ask about it by 2W", "Prepare for the SAT", "Read 3d", "Revise 2w", "Read on 3d", "Read due 2w",
  ]) {
    assert.equal(parseTrailingDate(text, now), null, text);
  }
  // A phrase inside the title counts too, and leaves the rest of the title.
  assert.deepEqual(parseTrailingDate("Read tomorrow about logic", now), { start: 5, end: 13, title: "Read about logic", dueOn: "2026-12-22" });
  assert.equal(dateKey(now), "2026-12-21");
  assert.equal(formatDue("2026-12-22", now), "Tomorrow");
  assert.equal(formatDue("2026-12-26", now), "Saturday");
  assert.equal(formatDue("2027-01-12", now), "12 Jan 2027");
  assert.equal(formatDueLong("2026-12-26", now), "Sat 26 Dec");
});

const row = (id, attributes) => ({ id, title: id, moduleId: "a", createdAt: 0, deleted: false, ...attributes });

test("groups by date or completion, respects scope, and caps done", () => {
  const todos = [
    row("today second", { dueOn: "2026-12-21", createdAt: 2 }),
    row("upcoming", { dueOn: "2026-12-22" }),
    row("today first", { dueOn: "2026-12-21", createdAt: 1 }),
    row("overdue", { dueOn: "2026-12-19" }),
    row("new undated", { createdAt: 8 }),
    row("old undated", { createdAt: 6 }),
    row("other module", { moduleId: "b" }),
    row("deleted", { deleted: true }),
    ...Array.from({ length: 104 }, (_, i) => row(`done ${i}`, { completedAt: i, dueOn: "2026-12-21" })),
  ];
  const groups = groupTodos(todos, { moduleId: "a", today: "2026-12-21" });
  assert.deepEqual(groups.map(group => group.id), ["overdue", "today", "upcoming", "none", "done"]);
  assert.deepEqual(groups.slice(0, -1).map(group => group.todos.map(todo => todo.id)), [
    ["overdue"], ["today first", "today second"], ["upcoming"], ["new undated", "old undated"],
  ]);
  assert.equal(groups[4].todos.length, 100);
  assert.equal(groups[4].todos[0].id, "done 103");
  assert.equal(groups[4].todos[99].id, "done 4");
});

test("a deadline that has come groups an open todo under today", () => {
  const today = "2026-12-21";
  const todos = [
    row("missed", { deadlineOn: "2026-12-20", createdAt: 1 }),
    row("due, planned later", { deadlineOn: today, dueOn: "2026-12-24", createdAt: 2 }),
    row("overdue", { deadlineOn: "2026-12-20", dueOn: "2026-12-20" }),
    row("later, planned", { deadlineOn: "2026-12-23", dueOn: "2026-12-22" }),
    row("later", { deadlineOn: "2026-12-23" }),
    row("done", { deadlineOn: "2026-12-20", completedAt: 1 }),
  ];
  const ids = options => Object.fromEntries(groupTodos(todos, { today, ...options }).map(group => [group.id, group.todos.map(todo => todo.id)]));
  assert.deepEqual(ids({ deadlines: true }), {
    overdue: ["overdue"], today: ["missed", "due, planned later"], upcoming: ["later, planned"], none: ["later"], done: ["done"],
  });
  assert.deepEqual(ids({}), {
    overdue: ["overdue"], upcoming: ["later, planned", "due, planned later"], none: ["missed", "later"], done: ["done"],
  });
});

test("failed optimistic edits roll back without losing later changes, and delete has durable undo and redo", async context => {
  const writes = [];
  const failure = Promise.withResolvers();
  context.mock.method(toast, "error", () => {});
  context.mock.method(console, "error", () => {});
  const oldWindow = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { command: inner, args }) {
        assert.equal(command, "core");
        assert.equal(inner, "save_todo");
        writes.push(JSON.parse(JSON.stringify(args)));
        if (writes.length === 2) await failure.promise;
        return true;
      },
    },
  };
  context.after(() => {
    globalThis.window = oldWindow;
    queryClient.removeQueries({ queryKey: todosKey });
  });

  const get = id => queryClient.getQueryData(todosKey).find(todo => todo.id === id);
  const todo = addTodo({ title: "Read the notes" });
  assert.equal(get(todo.id).title, "Read the notes");
  await setImmediate();
  updateTodo(todo.id, { title: "Edit that fails" });
  assert.equal(get(todo.id).title, "Edit that fails");
  completeTodo(todo.id, true);
  assert.equal(typeof get(todo.id).completedAt, "number");
  failure.reject(new Error("disk write failed"));
  await setImmediate();

  assert.equal(get(todo.id).title, "Read the notes");
  const completedAt = get(todo.id).completedAt;
  assert.deepEqual(writes.slice(0, 3), [
    { todo: { id: todo.id, title: "Read the notes", created_at: todo.createdAt, deleted: false } },
    { patch: { id: todo.id, change: { title: "Edit that fails" } } },
    { patch: { id: todo.id, change: { completed_at: completedAt } } },
  ]);
  assert.equal(toast.error.mock.callCount(), 1);
  assert.equal(undoTodo(), true);
  assert.equal(get(todo.id).completedAt, undefined);
  deleteTodo(todo.id);
  assert.equal(get(todo.id).deleted, true);
  assert.equal(undoTodo(), true);
  assert.equal(get(todo.id).deleted, false);
  assert.equal(todoHistoryStore.state.canRedo, true);
  assert.equal(redoTodo(), true);
  assert.equal(get(todo.id).deleted, true);
  await setImmediate();
  assert.deepEqual(writes[3].patch, { id: todo.id, change: { completed_at: null }, expected: { completed_at: completedAt } });
  assert.deepEqual(writes.slice(-3).map(write => write.patch.change.deleted), [true, false, true]);
});

test("a new todo refused outright is offered again", async context => {
  context.mock.method(toast, "error", () => {});
  const writes = [];
  const oldWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: { async invoke(_, { args }) { writes.push(JSON.parse(JSON.stringify(args))); return true; } } };
  context.after(() => {
    globalThis.window = oldWindow;
    queryClient.removeQueries({ queryKey: todosKey });
  });
  // A restore or a quit under way admits no writes.
  await exclusiveWrite(async () => { addTodo({ title: "Refused", moduleId: "a", dueOn: "2026-12-30" }); });
  assert.equal(writes.length, 0);
  toast.error.mock.calls[0].arguments[1].action.onClick();
  await setImmediate();
  const { title, module_id, due_on } = writes[0].todo;
  assert.deepEqual({ title, module_id, due_on }, { title: "Refused", module_id: "a", due_on: "2026-12-30" });
});

test("a deletion's undo takes back that deletion and nothing else", async context => {
  context.mock.method(toast, "error", () => {});
  context.mock.method(console, "error", () => {});
  let failing = false;
  const oldWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: { async invoke() { if (failing) throw new Error("disk write failed"); return true; } } };
  context.after(() => {
    globalThis.window = oldWindow;
    queryClient.removeQueries({ queryKey: todosKey });
  });
  const get = id => queryClient.getQueryData(todosKey).find(todo => todo.id === id);
  const first = addTodo({ title: "First" });
  const second = addTodo({ title: "Second" });
  await setImmediate();

  failing = true;
  let failed = 0;
  const lost = deleteTodo(first.id, () => failed++);
  await setImmediate();
  failing = false;
  lost();
  await setImmediate();
  assert.equal(failed, 1);
  assert.equal(get(first.id).deleted, false);
  assert.equal(get(second.id).deleted, false);

  const stale = deleteTodo(first.id);
  updateTodo(second.id, { title: "Later change" });
  stale();
  assert.equal(get(second.id).title, "Later change");
  assert.equal(get(first.id).deleted, true);

  deleteTodo(second.id)();
  assert.equal(get(second.id).deleted, false);
  await setImmediate();
});

test("undo and redo drop stale steps and allow another field to change", async context => {
  const writes = [];
  const oldWindow = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { args }) {
        writes.push(JSON.parse(JSON.stringify(args)));
        return true;
      },
    },
  };
  context.after(() => {
    globalThis.window = oldWindow;
    queryClient.removeQueries({ queryKey: todosKey });
  });

  const todo = addTodo({ title: "Original" });
  const get = () => queryClient.getQueryData(todosKey).find(item => item.id === todo.id);
  const sync = patch => queryClient.setQueryData(todosKey, [{ ...get(), ...patch }]);
  updateTodo(todo.id, { title: "Local rename" });
  await setImmediate();

  sync({ title: "Synced rename" });
  assert.equal(undoTodo(), true);
  await setImmediate();
  assert.equal(get().title, "Synced rename");
  assert.equal(writes.length, 2);
  assert.equal(todoHistoryStore.state.canRedo, false);

  updateTodo(todo.id, { title: "Second local rename" });
  await setImmediate();
  sync({ dueOn: "2026-12-26" });
  assert.equal(undoTodo(), true);
  await setImmediate();
  assert.equal(get().title, "Synced rename");
  assert.equal(get().dueOn, "2026-12-26");
  assert.deepEqual(writes.at(-1).patch, {
    id: todo.id, change: { title: "Synced rename" }, expected: { title: "Second local rename" },
  });

  sync({ title: "Another synced rename" });
  assert.equal(redoTodo(), true);
  await setImmediate();
  assert.equal(get().title, "Another synced rename");
  assert.equal(writes.length, 4);
  assert.equal(redoTodo(), false);
});

test("a todo refresh replaces a stale in-flight first read", async context => {
  const stale = Promise.withResolvers();
  const signals = [];
  const observer = new QueryObserver(queryClient, {
    queryKey: todosKey,
    queryFn: ({ signal }) => {
      signals.push(signal);
      return signals.length === 1 ? stale.promise : Promise.resolve([row("fresh")]);
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  context.after(() => {
    unsubscribe();
    queryClient.removeQueries({ queryKey: todosKey });
  });

  assert.equal(signals.length, 1);
  await refreshTodos();
  assert.equal(signals[0].aborted, true);
  assert.equal(signals.length, 2);
  stale.resolve([row("stale")]);
  await setImmediate();
  assert.deepEqual(queryClient.getQueryData(todosKey), [row("fresh")]);
});
