import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { PaintBucket, Table2 } from "lucide-react";
import { TableControlsView, type TablePlacement } from "../table-controls-view";
import { ColourPicker } from "../document-pickers";
import { CommandItems, CommandSubmenu } from "./command-menu";
import { Menu } from "./toolbar";
import { usePresentationValue } from "./state";
const tableValue = (s: EditorSnapshot) => ({ table: s.table, geometry: s.geometry, zoom: s.zoom, slide: s.currentSlide, revision: s.revision, mode: s.mode });
export function PresentationTableControls({ editor }: { editor: PptxEditorInstance }) {
  const state = usePresentationValue(editor, tableValue);
  const anchor = useRef<HTMLSpanElement>(null);
  const [placement, setPlacement] = useState<TablePlacement | null>(null);
  useLayoutEffect(() => {
    const host = anchor.current?.closest(".presentation-main");
    const measure = () => {
      const svg = host?.querySelector(".pptx-surface__slide");
      const geometry = state.geometry;
      if (!svg || !state.table || !geometry || geometry.rot || state.mode === "view") { setPlacement(null); return; }
      const rect = svg.getBoundingClientRect(); const snapshot = editor.snapshot();
      const left = rect.left + geometry.x / snapshot.slideWidth * rect.width;
      const top = rect.top + geometry.y / snapshot.slideHeight * rect.height;
      setPlacement({ left, top, right: left + geometry.cx / snapshot.slideWidth * rect.width, bottom: top + geometry.cy / snapshot.slideHeight * rect.height });
    };
    measure(); const observer = new ResizeObserver(measure); if (host) observer.observe(host);
    window.addEventListener("scroll", measure, true);
    return () => { observer.disconnect(); window.removeEventListener("scroll", measure, true); };
  }, [editor, state]);
  return <><span ref={anchor} hidden />{placement && createPortal(<TableControlsView placement={placement} caret append={column => { editor.exec(column ? { type: "insertColumn", where: "right" } : { type: "insertRow", where: "below" }); editor.focus(); }}>
    <Menu label="Table actions" icon={<Table2 />}><CommandItems editor={editor} actions={[["Add row above", { type: "insertRow", where: "above" }], ["Add row below", { type: "insertRow", where: "below" }], ["Add column left", { type: "insertColumn", where: "left" }], ["Add column right", { type: "insertColumn", where: "right" }], ["Delete row", { type: "deleteRow" }], ["Delete column", { type: "deleteColumn" }], ["Merge cells", { type: "mergeCells" }], ["Split cell", { type: "splitCell", rows: 1, cols: 2 }], ["Distribute rows", { type: "distributeRows" }], ["Distribute columns", { type: "distributeColumns" }]]} />
      <CommandSubmenu editor={editor} label="Row height" actions={[0.25, 0.5, 0.75, 1].map(inches => [`${inches} in`, { type: "setRowHeight", height: inches * 914400 }])} />
      <CommandSubmenu editor={editor} label="Column width" actions={[0.5, 1, 1.5, 2, 3].map(inches => [`${inches} in`, { type: "setColumnWidth", width: inches * 914400 }])} />
      <CommandSubmenu editor={editor} label="Cell borders" actions={[["All borders", { type: "setTableBorders", scope: "all", spec: { color: "#000000", width: 1 } }], ["Outside borders", { type: "setTableBorders", scope: "outside", spec: { color: "#000000", width: 1 } }], ["No borders", { type: "setTableBorders", scope: "none" }]]} />
    </Menu><ColourPicker label="Cell fill" icon={<PaintBucket className="size-4" />} disabled={false} none="No fill" onChange={color => { editor.exec({ type: "setCellFill", color }); editor.focus(); }} />
  </TableControlsView>, document.body)}</>;
}
