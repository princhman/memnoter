import { tableViewport } from "./table-viewport";
import { Plugin } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import type { EditorView } from "@tiptap/pm/view";
import type { Node } from "@tiptap/pm/model";

const minimumWidth = 48;

type Border = { table: HTMLTableElement; node: Node; pos: number; column: number; edgeX: number };
type Drag = Border & { pointer: number; x: number; clientX: number; left: number; widths: number[]; preview: number[]; scale: boolean; doc: Node; tableStyle: string; columnStyles: string[] };

// WebKit reports zero-sized <col> rectangles. Measure actual cells, preferring
// unmerged cells; if every row is merged, retain the saved proportions.
function measureColumns({ table, node }: Border) {
  const map = TableMap.get(node);
  const widths: number[] = Array(map.width).fill(0);
  const saved: number[] = [];
  node.firstChild?.forEach(cell => {
    for (let i = 0; i < cell.attrs.colspan; i++) saved.push(cell.attrs.colwidth?.[i] || 112);
  });
  const cells: { start: number; span: number; width: number }[] = [];
  node.forEach((row, rowOffset, rowIndex) => row.forEach((cell, offset, index) => {
    const dom = table.rows[rowIndex]?.cells[index];
    if (dom) cells.push({ start: map.colCount(rowOffset + 1 + offset), span: cell.attrs.colspan, width: dom.getBoundingClientRect().width });
  }));
  cells.sort((a, b) => a.span - b.span);
  for (const cell of cells) {
    let remaining = cell.width, weight = 0;
    for (let i = cell.start; i < cell.start + cell.span; i++) {
      remaining -= widths[i];
      if (!widths[i]) weight += saved[i];
    }
    for (let i = cell.start; i < cell.start + cell.span; i++) {
      if (!widths[i]) widths[i] = remaining * saved[i] / weight;
    }
  }
  return widths;
}

// Preview only the existing colgroup; the single commit uses the stock colwidth
// attribute. TableView also applies remote widths and works in read-only editors.
export function tableResizing() {
  let view: EditorView;
  let drag: Drag | null = null;
  let hovered: Border | null = null;
  let line: HTMLDivElement;

  const paint = (border: Border | null) => {
    hovered = border;
    view.dom.classList.toggle("table-resize-cursor", !!border);
    line.hidden = !border;
    if (!border) return;
    const rect = border.table.getBoundingClientRect();
    const x = drag ? rect.left + drag.preview.slice(0, border.column + 1).reduce((sum, width) => sum + width, 0) : border.edgeX;
    const clip = tableViewport(border.table);
    const top = Math.max(rect.top, clip.top), bottom = Math.min(rect.bottom, clip.bottom);
    line.hidden = x < clip.left || x > clip.right || top >= bottom;
    Object.assign(line.style, { left: `${Math.max(clip.left, Math.min(x - 1, clip.right - 2))}px`, top: `${top}px`, height: `${Math.max(0, bottom - top)}px` });
  };
  const findBorder = (event: PointerEvent): Border | null => {
    if (!view.editable || event.pointerType !== "mouse" || !(event.target instanceof Element)) return null;
    const cell = event.target.closest("td, th");
    const table = cell?.closest("table");
    if (!cell || !table || !view.dom.contains(table)) return null;
    const rect = cell.getBoundingClientRect();
    const left = Math.abs(event.clientX - rect.left) <= 5;
    if (!left && Math.abs(event.clientX - rect.right) > 5) return null;
    const $cell = view.state.doc.resolve(view.posAtDOM(cell, 0) + 1);
    for (let depth = $cell.depth; depth > 0; depth--) {
      if ($cell.node(depth).type.spec.tableRole !== "table") continue;
      const node = $cell.node(depth), pos = $cell.before(depth);
      const map = TableMap.get(node);
      const start = map.colCount($cell.before(depth + 2) - pos - 1);
      const column = left ? start - 1 : start + $cell.node(depth + 2).attrs.colspan - 1;
      return column >= 0 ? { table, node, pos, column, edgeX: left ? rect.left : rect.right } : null;
    }
    return null;
  };
  const restore = (current: Drag) => {
    current.table.style.cssText = current.tableStyle;
    current.table.querySelectorAll("col").forEach((col, i) => { col.style.cssText = current.columnStyles[i] ?? ""; });
  };
  const cleanup = () => {
    const current = drag;
    drag = null;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("keydown", keydown, true);
    view.dom.removeEventListener("lostpointercapture", cancel);
    if (current && view.dom.hasPointerCapture(current.pointer)) view.dom.releasePointerCapture(current.pointer);
    paint(null);
    return current;
  };
  const cancel = () => { const current = cleanup(); if (current) restore(current); };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
  };
  const preview = () => {
    if (!drag) return;
    // Horizontal scrolling moves the table under a stationary pointer. Include
    // that movement so the grabbed border stays under the pointer.
    const left = drag.table.getBoundingClientRect().left;
    const delta = drag.clientX - drag.x + drag.left - left;
    const width = drag.widths[drag.column];
    const prefix = drag.widths.slice(0, drag.column + 1).reduce((sum, value) => sum + value, 0);
    const ratio = Math.max(1 + delta / prefix, minimumWidth / Math.min(...drag.widths));
    const { scale, column: activeColumn } = drag;
    drag.preview = drag.widths.map((value, column) => Math.round(scale ? value * ratio : column === activeColumn ? Math.max(minimumWidth, width + delta) : value));
    const cols = drag.table.querySelectorAll("col");
    drag.preview.forEach((value, column) => { const col = cols[column]; if (col) { col.style.width = `${value}px`; col.style.minWidth = ""; } });
    drag.table.style.width = `${drag.preview.reduce((sum, value) => sum + value, 0)}px`;
    drag.table.style.minWidth = "";
    paint(drag);
    // Shrinking at the scroll limit can make the browser clamp scrollLeft.
    // That automatic adjustment must not feed back into another width change.
    drag.left += drag.table.getBoundingClientRect().left - left;
  };
  const scroll = () => {
    if (drag) preview();
    else if (hovered) paint(null);
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!event.buttons) { cancel(); return; }
    drag.clientX = event.clientX;
    preview();
    event.preventDefault();
  };
  const finish = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    drag.clientX = event.clientX;
    preview();
    const current = cleanup();
    if (!current) return;
    restore(current);
    if (current.preview.every((width, i) => width === Math.round(current.widths[i]))) return;
    const map = TableMap.get(current.node);
    const tr = view.state.tr;
    const seen = new Set<number>();
    map.map.forEach((offset, index) => {
      if (seen.has(offset)) return;
      seen.add(offset);
      const cell = current.node.nodeAt(offset);
      if (!cell) return;
      const column = index % map.width;
      tr.setNodeMarkup(current.pos + 1 + offset, null, { ...cell.attrs, colwidth: current.preview.slice(column, column + cell.attrs.colspan) });
    });
    const history = yUndoPluginKey.getState(view.state)?.undoManager;
    history?.stopCapturing();
    view.dispatch(tr);
    history?.stopCapturing();
  };
  return new Plugin({
    props: {
      handleDOMEvents: {
        pointermove: (_view, event) => { if (!drag) paint(findBorder(event)); return false; },
        pointerleave: () => { if (!drag) paint(null); return false; },
        pointerdown: (_view, event) => {
          if (event.button !== 0 || drag) return false;
          const border = findBorder(event);
          if (!border) return false;
          const widths = measureColumns(border);
          if (!widths.length || widths.some(width => width <= 0)) return false;
          drag = { ...border, pointer: event.pointerId, x: event.clientX, clientX: event.clientX, left: border.table.getBoundingClientRect().left, widths, preview: widths.map(Math.round), scale: event.shiftKey, doc: view.state.doc, tableStyle: border.table.style.cssText, columnStyles: Array.from(border.table.querySelectorAll("col"), col => col.style.cssText) };
          const offset = border.table.getBoundingClientRect().left - (border.table.parentElement?.getBoundingClientRect().left ?? 0) + (border.table.parentElement?.scrollLeft ?? 0);
          border.table.style.marginLeft = `${offset}px`;
          border.table.style.marginRight = "0";
          paint(border);
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", finish);
          window.addEventListener("pointercancel", cancel);
          window.addEventListener("blur", cancel);
          window.addEventListener("keydown", keydown, true);
          view.dom.addEventListener("lostpointercapture", cancel);
          view.dom.setPointerCapture(event.pointerId);
          event.preventDefault();
          return true;
        },
      },
    },
    view(editorView) {
      view = editorView;
      line = view.dom.ownerDocument.createElement("div");
      line.className = "table-column-resize-handle";
      line.hidden = true;
      view.dom.ownerDocument.body.appendChild(line);
      document.addEventListener("scroll", scroll, true);
      window.addEventListener("resize", scroll);
      return {
        update() {
          if (drag && view.state.doc !== drag.doc) {
            const current = cleanup();
            // A changed table was already rendered by its node view. An edit
            // elsewhere leaves this table untouched, so restore its preview.
            if (current?.table.isConnected) {
              const $pos = view.state.doc.resolve(view.posAtDOM(current.table, 0));
              for (let depth = $pos.depth; depth > 0; depth--) {
                if ($pos.node(depth) === current.node) { restore(current); break; }
              }
            }
          } else if (drag && !view.editable) cancel();
          else if (hovered && !drag) paint(null);
        },
        destroy() {
          document.removeEventListener("scroll", scroll, true);
          window.removeEventListener("resize", scroll);
          cancel(); line.remove();
        },
      };
    },
  });
}
