import type { captureTodoPlace } from "@/lib/todo-source";

export type TodoPlace = ReturnType<typeof captureTodoPlace>;

export const ADD_TODO_EVENT = "memnoter:add-todo";

// Opens quick capture for a place the caller already knows.
export function openTodoCapture(place?: TodoPlace) {
  window.dispatchEvent(new CustomEvent<TodoPlace | undefined>(ADD_TODO_EVENT, { detail: place }));
}
