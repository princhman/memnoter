import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { startOfDay, subscribeDay } from "@/lib/day-clock";
import { dateKey } from "@/lib/todo-date";
import { useTodos } from "@/lib/todos";
import { todoActions } from "./actions";
import { TodoComposer } from "./composer";
import { TodoList } from "./list";

export function useDay() {
  return useSyncExternalStore(subscribeDay, () => startOfDay(Date.now()));
}

export function TodoPage({ moduleId, onlyToday = false }: { moduleId?: string; onlyToday?: boolean }) {
  const { todos, isPending, error } = useTodos();
  const day = useDay();
  const today = useMemo(() => new Date(day), [day]);
  const composer = useRef<HTMLElement & { editor?: Editor }>(null);
  // Through the editor, which places its caret now. Left to itself it does so
  // later, and that scrolls a list Back has just put back.
  useEffect(() => composer.current?.editor?.view.focus(), []);

  return (
    <div className="mx-auto max-w-(--page-width) px-3 pb-10">
      {/* Section shortcuts still work from this always-focused field. */}
      <div data-section-shortcuts>
        <TodoComposer today={today} inputRef={composer} moduleId={moduleId} chooseModule={!moduleId}
          defaultDueOn={onlyToday ? dateKey(today) : undefined}
          onSubmit={todoActions.add}
          onArrowDown={() => document.querySelector<HTMLElement>("[data-todo-row]")?.focus()} />
      </div>
      {error && <p role="alert" className="px-2 py-2 text-sm text-destructive [overflow-wrap:anywhere]">{error.message}</p>}
      {!isPending && !error && <TodoList todos={todos} moduleId={moduleId} onlyToday={onlyToday} day={day} composer={composer} />}
    </div>
  );
}
