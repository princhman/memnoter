import type { Editor } from "@tiptap/core";
import { BookOpen, ListTodo, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useCommand } from "@/lib/commands";
import { action, isComposingKey, matchesShortcut } from "@/lib/shortcuts";
import { captureTodoPlace, focusOrigin } from "@/lib/todo-source";
import { useOverdueRollover } from "@/lib/todos";
import { todoActions } from "./actions";
import { TodoComposer, type ComposedTodo } from "./composer";
import { ADD_TODO_EVENT, type TodoPlace } from "./open-capture";
import { useDay } from "./page";
import { sourceIcons } from "./row";

// Returns focus with the caret, selection and scroll position it had.
function rememberFocus(origin: ReturnType<typeof focusOrigin>) {
  const element = origin.element as (HTMLElement & { editor?: Editor }) | null;
  const ends = origin.selection;
  return () => {
    // ProseMirror puts its own selection back.
    if (element?.editor && !element.editor.isDestroyed) { element.editor.view.focus(); return; }
    element?.focus({ preventScroll: true });
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return;
    // Anchor and focus, so a selection made backwards stays backwards.
    if (ends && ends[0].isConnected && ends[2].isConnected) window.getSelection()?.setBaseAndExtent(...ends);
  };
}

export function TodoCapture() {
  const [capture, setCapture] = useState<{ place: TodoPlace; restore: () => void } | null>(null);
  // Kept while the dialog closes, so its content does not change on the way out.
  const [shown, setShown] = useState<TodoPlace>({});
  const [placed, setPlaced] = useState(true);
  const open = useRef(false);
  const input = useRef<HTMLElement & { editor?: Editor }>(null);
  const day = useDay();
  const today = useMemo(() => new Date(day), [day]);
  // Mounted for the app's whole life, so overdue todos move on any page.
  useOverdueRollover();

  const show = useCallback((place?: TodoPlace, origin = focusOrigin()) => {
    if (open.current) return;
    open.current = true;
    // Read before the dialog takes focus and the selection with it.
    const next = { place: place ?? captureTodoPlace(origin.element), restore: rememberFocus(origin) };
    setShown(next.place);
    setPlaced(true);
    setCapture(next);
  }, []);
  const close = () => { open.current = false; setCapture(null); };
  const restore = useRef<() => void>(undefined);
  if (capture) restore.current = capture.restore;

  useEffect(() => {
    const onRequest = (event: Event) => show((event as CustomEvent<TodoPlace | undefined>).detail);
    const onKeyDown = (event: KeyboardEvent) => {
      if (isComposingKey(event) || !matchesShortcut(event, action("todo.add").keys) || event.repeat) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      show();
    };
    window.addEventListener(ADD_TODO_EVENT, onRequest);
    // Before the note or the PDF can claim the keys.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener(ADD_TODO_EVENT, onRequest);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [show]);
  const openFromPalette = useCallback(() => show(undefined, focusOrigin(true)), [show]);
  useCommand({ ...action("todo.add"), icon: ListTodo, keywords: ["task", "new"], run: openFromPalette });

  const place = placed ? shown : undefined;
  const label = place?.label;
  const PlaceIcon = place?.source ? sourceIcons[place.source.type] : BookOpen;
  const submit = (todo: ComposedTodo) => {
    todoActions.add({ ...todo, source: place?.source && { ...place.source, label: label ?? place.source.label } });
    close();
  };

  return (
    <Dialog open={!!capture} onOpenChange={(next, details) => {
      if (next) return;
      // The mention menu sits outside the dialog but belongs to its field.
      if (details.reason === "outside-press" && details.event.target instanceof Element && details.event.target.closest("[data-mention-menu]")) details.cancel();
      else close();
    }}>
      <DialogContent showCloseButton={false} initialFocus={() => { input.current?.editor?.commands.selectAll(); return input.current; }}
        finalFocus={() => { restore.current?.(); return false; }}
        // The page stays sharp: it is what is being written about.
        overlayClassName="supports-backdrop-filter:backdrop-blur-none"
        className="top-[18%] translate-y-0 gap-0 p-1.5 sm:max-w-xl">
        <DialogTitle className="sr-only">Add todo</DialogTitle>
        <TodoComposer large today={today} inputRef={input} initialTitle={shown.title}
          moduleId={place?.moduleId} chooseModule={!place?.moduleId} onSubmit={submit} />
        {label && (
          <div data-todo-place className="flex min-w-0 items-center gap-2.5 px-2 pb-1 text-xs text-muted-foreground">
            <span className="flex w-4 shrink-0 justify-center"><PlaceIcon aria-hidden="true" className="size-3" /></span>
            <span className="min-w-0 truncate">{label}</span>
            <Button variant="ghost" size="icon-xs" className="-ml-1.5 shrink-0 text-muted-foreground" aria-label="Remove link"
              onClick={() => { setPlaced(false); input.current?.focus(); }}>
              <X className="size-3" />
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
