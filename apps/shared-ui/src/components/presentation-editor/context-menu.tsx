import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorCommand } from "@pptx-editor.dev/core/contracts";
import { presentationClipboard } from "./clipboard";
import { EditorContextSurface } from "../editor-context-surface";
export function PresentationContextMenu({ editor, children }: { editor: PptxEditorInstance; children: ReactNode }) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!position) return; const close = () => setPosition(null); document.addEventListener("pointerdown", close); return () => document.removeEventListener("pointerdown", close); }, [position]);
  const snapshot = editor.snapshot();
  const actions: [string, EditorCommand][] = [
    ...(snapshot.selection.kind === "none" ? [["New slide", { type: "addSlide" }], ["Text box", { type: "insertTextBox" }], ["Rectangle", { type: "insertShape", preset: "rect" }]] satisfies [string, EditorCommand][] : []),
    ...(snapshot.selection.kind === "text" ? [["Bold", { type: "toggleBold" }], ["Italic", { type: "toggleItalic" }], ["Bulleted list", { type: "toggleBullets" }], ["Increase list level", { type: "indent", direction: 1 }], ["Decrease list level", { type: "indent", direction: -1 }], ["Clear formatting", { type: "clearFormatting" }]] satisfies [string, EditorCommand][] : []),
    ...(snapshot.image ? [["Crop", { type: "toggleCrop" }], ["Fit image to frame", { type: "cropImage", crop: { kind: "fit" } }], ["Reset image", { type: "resetImage" }]] satisfies [string, EditorCommand][] : []),
    ...(snapshot.table ? [["Add row above", { type: "insertRow", where: "above" }], ["Add row below", { type: "insertRow", where: "below" }], ["Add column left", { type: "insertColumn", where: "left" }], ["Add column right", { type: "insertColumn", where: "right" }], ["Merge cells", { type: "mergeCells" }], ["Delete row", { type: "deleteRow" }], ["Delete column", { type: "deleteColumn" }]] satisfies [string, EditorCommand][] : []),
    ...([["Duplicate", { type: "duplicate" }], ["Bring to front", { type: "order", move: "front" }], ["Send to back", { type: "order", move: "back" }], ["Group", { type: "group" }], ["Ungroup", { type: "ungroup" }], ["Rotate 90°", { type: "rotateObjects", degrees: 90 }], ["Delete", { type: "delete" }]] satisfies [string, EditorCommand][]),
  ];
  return <div className="presentation-canvas-wrap" onContextMenu={e => { e.preventDefault(); setQuery(""); setPosition({ x: e.clientX, y: e.clientY }); }}>
    {children}{position && <div onPointerDown={e => e.stopPropagation()}><EditorContextSurface {...position} query={query} setQuery={setQuery} input={input} hasSelection={editor.snapshot().selection.kind !== "none"} clipboard={command => { void presentationClipboard(editor, command); setPosition(null); }} onKeyDown={e => { if (e.key === "Escape") { setPosition(null); editor.focus(); } }}>{actions.filter(([label, command]) => editor.can(command).ok && label.toLowerCase().includes(query.toLowerCase())).map(([label, command]) => <button type="button" key={label} disabled={!editor.can(command).ok} className="presentation-context-action" onClick={() => { editor.exec(command); setPosition(null); editor.focus(); }}>{label}</button>)}</EditorContextSurface></div>}
  </div>;
}
