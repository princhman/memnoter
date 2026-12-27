import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Bold, FileText, Italic, MessageSquareCode, type LucideIcon } from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { toggleLineComment } from "@codemirror/commands";
import { menuRowClass } from "@/components/ui/surface";
import { EditorContextSurface, editorContextListClass } from "@/components/editor-context-surface";
import { wrap } from "./source-editor";
import { ShortcutHint } from "./shortcuts";

type Action = { label: string; run: () => void; icon: LucideIcon; id?: string };

export function LatexContextMenu({ view, host, insert, inserts, showInPdf }: {
  showInPdf?: () => void;
  view: RefObject<EditorView | null>;
  host: RefObject<HTMLElement | null>;
  insert: (text: string) => void;
  inserts: readonly (readonly [string, string, LucideIcon])[];
}) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const close = () => { setPosition(null); view.current?.focus(); };
  useEffect(() => {
    const element = host.current;
    const open = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".cm-editor")) return;
      event.preventDefault();
      setQuery("");
      setPosition({ x: event.clientX, y: event.clientY });
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest("[data-editor-context-menu]")) setPosition(null);
    };
    element?.addEventListener("contextmenu", open);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      element?.removeEventListener("contextmenu", open);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [host]);
  if (!position || !view.current) return null;
  const actions: Action[] = [
    ...(showInPdf ? [{ label: "Show in PDF", icon: FileText, id: "latex.show-pdf", run: showInPdf }] : []),
    ...(!view.current.state.readOnly ? [
      { label: "Bold", icon: Bold, id: "text.bold", run: () => { if (view.current) wrap(view.current, "textbf"); } },
      { label: "Italic", icon: Italic, id: "text.italic", run: () => { if (view.current) wrap(view.current, "textit"); } },
      { label: "Toggle line comment", icon: MessageSquareCode, id: "latex.comment", run: () => { if (view.current) toggleLineComment(view.current); } },
      ...inserts.map(([label, text, icon]) => ({ label: `Insert ${label.toLowerCase()}`, icon, run: () => insert(text) })),
    ] : []),
  ].filter(action => action.label.toLowerCase().includes(query.toLowerCase()));
  const perform = (action: Action) => { close(); action.run(); };
  return createPortal(<EditorContextSurface {...position} query={query} setQuery={setQuery} input={input}
    hasSelection={!view.current.state.selection.main.empty} clipboard={async command => {
      const editor = view.current;
      if (!editor) return;
      const { from, to } = editor.state.selection.main;
      if (command === "paste") insert(await navigator.clipboard.readText());
      else {
        await navigator.clipboard.writeText(editor.state.sliceDoc(from, to));
        if (command === "cut") editor.dispatch({ changes: { from, to, insert: "" } });
      }
      close();
    }} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-context-action]"));
        if (!buttons.length) return;
        event.preventDefault();
        const index = buttons.findIndex(button => button === event.target);
        const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : (index <= 0 ? buttons.length : index) - 1;
        buttons[next].focus();
      }
      if (event.key === "Enter" && event.target === input.current && actions[0]) {
        event.preventDefault();
        perform(actions[0]);
      }
    }}>
    <div className={editorContextListClass}>
      {actions.map(action => <button data-context-action key={action.label} type="button" className={menuRowClass}
        onClick={() => perform(action)}>
        <action.icon aria-hidden="true" />
        <span className="flex-1 text-left">{action.label}</span>
        {action.id && <ShortcutHint id={action.id} />}
      </button>)}
      {!actions.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matching commands</p>}
    </div>
  </EditorContextSurface>, document.body);
}
