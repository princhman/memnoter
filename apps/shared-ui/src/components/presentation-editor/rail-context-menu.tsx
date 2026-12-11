import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorCommand } from "@pptx-editor.dev/core/contracts";
import { EditorContextSurface } from "../editor-context-surface";
import { presentationClipboard } from "./clipboard";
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
  const actions = [["New slide", { type: "addSlide" }], ["Duplicate", { type: "duplicateSlides", indices: snapshot.selectedSlides }], [snapshot.slides[snapshot.currentSlide]?.hidden ? "Show slide" : "Hide slide", { type: "setSlidesHidden", indices: snapshot.selectedSlides, hidden: !snapshot.slides[snapshot.currentSlide]?.hidden }], ["Delete", { type: "deleteSlides", indices: snapshot.selectedSlides }]] satisfies [string, EditorCommand][];
  return <div className="contents" onContextMenuCapture={event => {
    if (!(event.target instanceof Element)) return;
    const list = event.target.closest<HTMLElement>(".presentation-slide-list"); if (!list) return;
    event.preventDefault(); event.stopPropagation(); rail.current = list;
    const slide = event.target.closest(".presentation-slide");
    if (slide) { const index = [...list.querySelectorAll(".presentation-slide")].indexOf(slide); if (index >= 0 && !editor.snapshot().selectedSlides.includes(index)) editor.selectSlide(index); }
    setQuery(""); setPosition({ x: event.clientX, y: event.clientY });
  }}>{children}{position && createPortal(<div onPointerDown={event => event.stopPropagation()}><EditorContextSurface {...position} query={query} setQuery={setQuery} input={input} hasSelection={snapshot.selectedSlides.length > 0} clipboard={command => { void presentationClipboard(editor, command, rail.current); setPosition(null); }} onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") { setPosition(null); rail.current?.focus(); } }}>{actions.filter(([label]) => label.toLowerCase().includes(query.toLowerCase())).map(([label, command]) => <button key={label} type="button" className="presentation-context-action" disabled={!editor.can(command).ok} onClick={() => { editor.exec(command); setPosition(null); rail.current?.focus(); }}>{label}</button>)}</EditorContextSurface></div>, document.body)}</div>;
}
