import { useLayoutEffect, useRef, type ReactNode, type KeyboardEvent, type RefObject } from "react";
import { ClipboardPaste, Copy, Scissors } from "lucide-react";
import { surfaceClass } from "./ui/surface";

export const editorContextListClass = "min-h-0 max-h-[min(18rem,var(--suggestion-max-height,18rem))] overflow-y-auto [scrollbar-gutter:stable] [scrollbar-width:thin]";

export function EditorContextSurface({ x, y, query, setQuery, input, hasSelection, clipboard, onKeyDown, before, linkedList = false, children }: {
  x: number; y: number; query: string; setQuery: (value: string) => void;
  input: RefObject<HTMLInputElement | null>; hasSelection: boolean;
  clipboard: (command: "cut" | "copy" | "paste") => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  before?: ReactNode;
  /** The list is a listbox that marks its active option on the input. Other lists move focus to their buttons. */
  linkedList?: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let frame = 0;
    const position = () => {
      frame = 0;
      const el = root.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      el.style.left = `${Math.max(0, Math.min(x, innerWidth - rect.width))}px`;
      el.style.top = `${Math.max(0, Math.min(y, innerHeight - rect.height))}px`;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(position); };
    const observer = new ResizeObserver(schedule);
    if (root.current) observer.observe(root.current);
    schedule(); input.current?.focus({ preventScroll: true });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [x, y, input]);
  return <div ref={root} data-editor-context-menu="" className={`${surfaceClass} fixed z-50 flex w-max min-w-[min(14rem,100vw)] max-w-[100vw] flex-col p-1 whitespace-nowrap`} style={{ left: x, top: y, maxHeight: "100vh", overflowY: "auto" }} onKeyDown={onKeyDown}>
    {before}
    <div className="mx-1 mb-1 flex shrink-0 items-center gap-0.5">
      <input ref={input} {...(linkedList && { role: "combobox", "aria-autocomplete": "list", "aria-expanded": true })} aria-label="Filter insert commands" placeholder="Search actions…" className="min-w-0 flex-1 px-1 py-1 text-sm outline-none" value={query} onChange={event => setQuery(event.target.value)} />
      {([["cut", "Cut", Scissors], ["copy", "Copy", Copy], ["paste", "Paste", ClipboardPaste]] as const).map(([command, label, Icon]) => <button key={command} type="button" aria-label={label} title={label} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40" disabled={command !== "paste" && !hasSelection} onMouseDown={event => event.preventDefault()} onClick={() => clipboard(command)}><Icon className="size-3.5" /></button>)}
    </div>
    {children}
  </div>;
}

export async function pasteClipboard(view: import("@tiptap/pm/view").EditorView) {
  if (view.dom.ownerDocument.execCommand("paste")) return;
  const transfer = new DataTransfer();
  try {
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        const blob = await item.getType(type);
        if (type === "text/html" || type === "text/plain") transfer.setData(type, await blob.text());
        else if (type.startsWith("image/")) transfer.items.add(new File([blob], "Pasted image", { type }));
      }
    }
  } catch {
    transfer.setData("text/plain", await navigator.clipboard.readText());
  }
  if (!view.isDestroyed) view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
}
