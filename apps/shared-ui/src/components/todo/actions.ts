import { toast } from "sonner";
import { addTodo, completeTodo, deleteTodo, redoTodo, undoTodo, updateTodo } from "@/lib/todos";

// The toast's Undo takes back its own deletion while that is the latest change,
// so it goes away with the next one.
const DELETED = "todo-deleted";
const dismiss = () => toast.dismiss(DELETED);
let offered: (() => void) | undefined;

export const todoActions = {
  add(input: Parameters<typeof addTodo>[0]) { dismiss(); addTodo(input); },
  update(id: string, patch: Parameters<typeof updateTodo>[1]) { dismiss(); updateTodo(id, patch); },
  complete(id: string, done: boolean) { dismiss(); completeTodo(id, done); },
  undo() { dismiss(); undoTodo(); },
  redo() { dismiss(); redoTodo(); },
  remove(id: string) {
    const undo: (() => void) | undefined = deleteTodo(id, () => { if (offered === undo) dismiss(); });
    if (!undo) return;
    offered = undo;
    toast("Todo deleted", { id: DELETED, action: { label: "Undo", onClick: undo } });
  },
};
