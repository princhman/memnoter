import { MoreHorizontal, ArrowDown, ArrowUp, CopyPlus, Eye, EyeOff, SquarePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { CommandItems, contextCommandKey, MenuIcon, ShortcutHint, presentationCommandRowClass, type PresentationAction } from "./command-menu";
import { EditorContextSurface, editorContextListClass } from "../editor-context-surface";
import { presentationClipboard } from "./clipboard";
import { moveSlideCommand } from "./shortcuts";
import { Menu } from "./toolbar";
import { usePresentationValue } from "./state";
import { DropdownMenuItem, DropdownMenuSeparator } from "../ui/dropdown-menu";

function slideActions(snapshot: EditorSnapshot) {
  const hidden = snapshot.slides[snapshot.currentSlide]?.hidden;
  const moveUp = moveSlideCommand(snapshot, true, -1);
  const moveDown = moveSlideCommand(snapshot, true, 1);
  const actions = [
    ["New slide", SquarePlus, { type: "addSlide" }],
    ["Duplicate", CopyPlus, { type: "duplicateSlides", indices: snapshot.selectedSlides }],
    [hidden ? "Show slide" : "Hide slide", hidden ? Eye : EyeOff, { type: "setSlidesHidden", indices: snapshot.selectedSlides, hidden: !hidden }],
    ...(moveUp ? [["Move slide up", ArrowUp, moveUp] as const] : []),
    ...(moveDown ? [["Move slide down", ArrowDown, moveDown] as const] : []),
    ["Delete", Trash2, { type: "deleteSlides", indices: snapshot.selectedSlides }],
  ] satisfies PresentationAction[];
  return { actions, moveUp };
}
const railMenuValue = (snapshot: EditorSnapshot) => ({
  selected: snapshot.selectedSlides, current: snapshot.currentSlide, mode: snapshot.mode,
  hidden: snapshot.slides[snapshot.currentSlide]?.hidden, count: snapshot.slides.length,
});
export function SlideActions({ editor, list }: { editor: PptxEditorInstance; list: RefObject<HTMLDivElement | null> }) {
  const { mode, selected } = usePresentationValue(editor, railMenuValue);
  const { actions } = slideActions(editor.snapshot());
  return <Menu label="Slide actions" icon={<MoreHorizontal />} disabled={mode === "view"}>
    <DropdownMenuItem disabled={!selected.length} onClick={() => void presentationClipboard(editor, "cut", list.current)}>Cut slide</DropdownMenuItem>
    <DropdownMenuItem disabled={!selected.length} onClick={() => void presentationClipboard(editor, "copy", list.current)}>Copy slide</DropdownMenuItem>
    <DropdownMenuItem onClick={() => void presentationClipboard(editor, "paste", list.current)}>Paste slides</DropdownMenuItem>
    <DropdownMenuSeparator />
    <CommandItems editor={editor} actions={actions.slice(1)} />
  </Menu>;
}


export function PresentationRailMenu({ editor, children }: { editor: PptxEditorInstance; children: ReactNode }) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const rail = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!position) return;
    const close = () => setPosition(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [position]);
  const snapshot = editor.snapshot();
  const { actions, moveUp } = slideActions(snapshot);
  const visible = actions.filter(([label]) => label.toLowerCase().includes(query.toLowerCase()));
  return <div className="contents" onContextMenuCapture={event => {
    if (!(event.target instanceof Element)) return;
    const list = event.target.closest<HTMLElement>(".presentation-slide-list"); if (!list) return;
    event.preventDefault(); event.stopPropagation(); rail.current = list;
    const slide = event.target.closest(".presentation-slide");
    if (slide) { const index = [...list.querySelectorAll(".presentation-slide")].indexOf(slide); if (index >= 0 && !editor.snapshot().selectedSlides.includes(index)) editor.selectSlide(index); }
    setQuery(""); setPosition({ x: event.clientX, y: event.clientY });
  }}>{children}{position && createPortal(<div onPointerDown={event => event.stopPropagation()}><EditorContextSurface {...position} query={query} setQuery={setQuery} input={input} hasSelection={snapshot.selectedSlides.length > 0} clipboard={command => { void presentationClipboard(editor, command, rail.current); setPosition(null); }} onKeyDown={event => contextCommandKey(event, () => { setPosition(null); rail.current?.focus(); })}>
    <div className={editorContextListClass}>
      {!visible.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matching commands</p>}
      {visible.map(([label, icon, command]) => <button data-context-action key={label} type="button" className={presentationCommandRowClass(command)} disabled={!editor.can(command).ok} onClick={() => { editor.exec(command); setPosition(null); rail.current?.focus(); }}><MenuIcon icon={icon} /><span className="min-w-0 truncate" title={label}>{label}</span>{command.type === "moveSlides" ? <ShortcutHint id={command === moveUp ? "moveSlideUp" : "moveSlideDown"} /> : <ShortcutHint command={command} />}</button>)}
    </div>
  </EditorContextSurface></div>, document.body)}</div>;
}
