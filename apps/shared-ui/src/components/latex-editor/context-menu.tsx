import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { EditorView } from "@codemirror/view";
import { EditorContextSurface, editorContextListClass } from "@/components/editor-context-surface";
import { wrap } from "./source-editor";
import { toggleComment } from "@codemirror/commands";
export function LatexContextMenu({ view, host, insert, inserts, showInPdf }: { showInPdf?: () => void; view: RefObject<EditorView | null>; host: RefObject<HTMLElement | null>; insert: (text: string) => void; inserts: string[][] }) {
  const [position, setPosition] = useState<{x: number; y: number} | null>(null), [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const close = () => { setPosition(null); view.current?.focus(); };
  useEffect(() => {
    const element = host.current;
    const open = (event: MouseEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.cm-editor')) return; event.preventDefault(); setQuery(""); setPosition({x:event.clientX,y:event.clientY}); };
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Element && !event.target.closest('[data-editor-context-menu]')) setPosition(null); };
    element?.addEventListener('contextmenu',open); document.addEventListener('pointerdown',dismiss);
    return () => { element?.removeEventListener('contextmenu',open); document.removeEventListener('pointerdown',dismiss); };
  }, [host]);
  if (!position || !view.current) return null;
  const actions = [
    ...(showInPdf ? [{ label: "Show in PDF", run: showInPdf }] : []),
    { label: 'Bold', run: () => { if (view.current) wrap(view.current,'textbf'); } },
    { label: 'Italic', run: () => { if (view.current) wrap(view.current,'textit'); } },
    { label: 'Comment', run: () => { if (view.current) toggleComment(view.current); } },
    ...inserts.map(([label,text]) => ({label:`Insert ${label.toLowerCase()}`,run:()=>insert(text)})),
  ].filter(action => action.label.toLowerCase().includes(query.toLowerCase()));
  return createPortal(<EditorContextSurface {...position} query={query} setQuery={setQuery} input={input} hasSelection={!view.current.state.selection.main.empty} clipboard={async command => {
    const editor = view.current; if (!editor) return; const {from,to} = editor.state.selection.main;
    if (command === 'paste') insert(await navigator.clipboard.readText());
    else { await navigator.clipboard.writeText(editor.state.sliceDoc(from,to)); if(command === 'cut') editor.dispatch({changes:{from,to,insert:''}}); }
    close();
  }} onKeyDown={event => { if(event.key==='Escape') close(); if(event.key==='Enter' && actions[0]) { close(); actions[0].run(); } }}><div className={editorContextListClass}>{actions.map(action => <button key={action.label} className="block w-full rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent" onClick={() => { close(); action.run(); }}>{action.label}</button>)}</div></EditorContextSurface>,document.body);
}
