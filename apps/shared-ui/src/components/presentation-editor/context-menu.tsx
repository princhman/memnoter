import { ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, Bold, BringToFront, Columns2, CopyPlus, Crop, Group, IndentDecrease, IndentIncrease, Italic, List, RectangleHorizontal, RemoveFormatting, RotateCcw, RotateCw, Rows2, Scan, SendToBack, SquarePlus, TableCellsMerge, Trash2, Type, Ungroup } from "lucide-react";
import { createPortal } from "react-dom";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { contextCommandKey, MenuIcon, ShortcutHint, presentationCommandRowClass, type PresentationAction } from "./command-menu";
import { presentationClipboard } from "./clipboard";
import { DropdownMenuSeparator } from "../ui/dropdown-menu";
import { EditorContextSurface, editorContextListClass } from "../editor-context-surface";
export function PresentationContextMenu({ editor, children }: { editor: PptxEditorInstance; children: ReactNode }) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!position) return; const close = () => setPosition(null); document.addEventListener("pointerdown", close); return () => document.removeEventListener("pointerdown", close); }, [position]);
  const snapshot = editor.snapshot();
  const actionGroups: PresentationAction[][] = [
    snapshot.selection.kind === "none" ? [["New slide", SquarePlus, { type: "addSlide" }], ["Text box", Type, { type: "insertTextBox" }], ["Rectangle", RectangleHorizontal, { type: "insertShape", preset: "rect" }]] : [],
    snapshot.selection.kind === "text" ? [["Bold", Bold, { type: "toggleBold" }], ["Italic", Italic, { type: "toggleItalic" }], ["Bulleted list", List, { type: "toggleBullets" }], ["Increase list level", IndentIncrease, { type: "indent", direction: 1 }], ["Decrease list level", IndentDecrease, { type: "indent", direction: -1 }], ["Clear formatting", RemoveFormatting, { type: "clearFormatting" }]] : [],
    snapshot.image ? [["Crop", Crop, { type: "toggleCrop" }], ["Fit image to frame", Scan, { type: "cropImage", crop: { kind: "fit" } }], ["Reset image", RotateCcw, { type: "resetImage" }]] : [],
    snapshot.table ? [["Add row above", ArrowUpToLine, { type: "insertRow", where: "above" }], ["Add row below", ArrowDownToLine, { type: "insertRow", where: "below" }], ["Add column left", ArrowLeftToLine, { type: "insertColumn", where: "left" }], ["Add column right", ArrowRightToLine, { type: "insertColumn", where: "right" }], ["Merge cells", TableCellsMerge, { type: "mergeCells" }], ["Delete row", Rows2, { type: "deleteRow" }], ["Delete column", Columns2, { type: "deleteColumn" }]] : [],
    [["Bring to front", BringToFront, { type: "order", move: "front" }], ["Send to back", SendToBack, { type: "order", move: "back" }], ["Group", Group, { type: "group" }], ["Ungroup", Ungroup, { type: "ungroup" }], ["Rotate 90°", RotateCw, { type: "rotateObjects", degrees: 90 }]],
    [["Duplicate", CopyPlus, { type: "duplicate" }], ["Delete", Trash2, { type: "delete" }]],
  ];
  const visibleGroups = position ? actionGroups
    .map(group => group.filter(([label, , command]) => editor.can(command).ok && label.toLowerCase().includes(query.toLowerCase())))
    .filter(group => group.length > 0) : [];
  return <div className="presentation-canvas-wrap" onContextMenu={e => { e.preventDefault(); setQuery(""); setPosition({ x: e.clientX, y: e.clientY }); }}>
    {children}{position && createPortal(<div onPointerDown={e => e.stopPropagation()}><EditorContextSurface {...position} query={query} setQuery={setQuery} input={input} hasSelection={editor.snapshot().selection.kind !== "none"} clipboard={command => { void presentationClipboard(editor, command); setPosition(null); }} onKeyDown={event => contextCommandKey(event, () => { setPosition(null); editor.focus(); })}>
      <div className={editorContextListClass}>
      {!visibleGroups.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matching commands</p>}
      {visibleGroups.map((group, index) => <Fragment key={group[0][0]}>
      {index > 0 && <DropdownMenuSeparator className="shrink-0" />}
      {group.map(([label, icon, command]) => <button data-context-action type="button" key={label} disabled={!editor.can(command).ok} className={presentationCommandRowClass(command)} onClick={() => { editor.exec(command); setPosition(null); editor.focus(); }}><MenuIcon icon={icon} /><span className="min-w-0 truncate" title={label}>{label}</span><ShortcutHint command={command} /></button>)}
    </Fragment>)}
      </div>
    </EditorContextSurface></div>, document.body)}
  </div>;
}
