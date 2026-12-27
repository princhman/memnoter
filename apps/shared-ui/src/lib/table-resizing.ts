import { tableViewport } from "./table-viewport";
import { Plugin } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import type { EditorView } from "@tiptap/pm/view";
import type { Node } from "@tiptap/pm/model";

const minimumWidth = 48;

type Border = { table: HTMLTableElement; node: Node; pos: number; row: boolean; leading: boolean; index: number; edge: number };
type Drag = Border & {
  pointer: number; start: number; pointerPos: number; origin: number; movement: number;
  sizes: number[]; preview: number[]; scale: boolean; doc: Node;
  tableStyle: string; columnStyles: string[]; width: number; height: number; offset: number;
  wrapper: HTMLElement; translate: string; rowPreview?: HTMLStyleElement;
};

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

// Keep row previews outside the editable tbody so ProseMirror never parses
// intermediate heights into a document transaction.
function rowPreview(table: HTMLTableElement, pointer: number) {
  const style = table.ownerDocument.createElement("style");
  table.dataset.rowPreview = String(pointer);
  table.ownerDocument.head.append(style);
  return style;
}

export function tableResizing() {
  let view: EditorView;
  let drag: Drag | null = null;
  let hovered: Border | null = null;
  let line: HTMLDivElement;

  const paint = (border: Border | null) => {
    hovered = border;
    view.dom.classList.toggle("table-resize-cursor", !!border && !border.row);
    view.dom.classList.toggle("table-row-resize-cursor", !!border?.row);
    line.hidden = !border;
    if (!border) return;
    const rect = border.table.getBoundingClientRect();
    const clip = tableViewport(border.table, !!drag?.row);
    const edge = drag ? drag.edge + drag.movement : border.edge;
    if (border.row) {
      const left = Math.max(rect.left, clip.left), right = Math.min(rect.right, clip.right);
      line.hidden = edge < clip.top || edge > clip.bottom || left >= right;
      Object.assign(line.style, { top: `${edge - 1}px`, left: `${left}px`, width: `${Math.max(0, right - left)}px`, height: "2px" });
    } else {
      const top = Math.max(rect.top, clip.top), bottom = Math.min(rect.bottom, clip.bottom);
      line.hidden = (!drag?.leading && (edge < clip.left || edge > clip.right)) || top >= bottom;
      Object.assign(line.style, { left: `${drag?.leading ? edge - 1 : Math.max(clip.left, Math.min(edge - 1, clip.right - 2))}px`, top: `${top}px`, height: `${Math.max(0, bottom - top)}px`, width: "2px" });
    }
  };
  const findBorder = (event: PointerEvent): Border | null => {
    if (!view.editable || event.pointerType !== "mouse" || !(event.target instanceof Element)) return null;
    let cell = event.target.closest("td, th");
    // A collapsed outer border can hit the wrapper, particularly on the
    // left of a right-aligned table. Probe just inside its nearest edge.
    if (!cell) {
      const candidate = event.target.closest(".tableWrapper")?.querySelector("table");
      if (!candidate) return null;
      const box = candidate.getBoundingClientRect();
      if (event.clientX < box.left - 5 || event.clientX > box.right + 5 ||
          event.clientY < box.top - 5 || event.clientY > box.bottom + 5) return null;
      cell = candidate.ownerDocument.elementFromPoint(
        Math.max(box.left + 2, Math.min(event.clientX, box.right - 2)),
        Math.max(box.top + 2, Math.min(event.clientY, box.bottom - 2)),
      )?.closest("td, th") ?? null;
      if (cell?.closest("table") !== candidate) return null;
    }
    const table = cell?.closest("table");
    if (!cell || !table || !view.dom.contains(table)) return null;
    const rect = cell.getBoundingClientRect();
    const left = Math.abs(event.clientX - rect.left), right = Math.abs(event.clientX - rect.right);
    const top = Math.abs(event.clientY - rect.top), bottom = Math.abs(event.clientY - rect.bottom);
    if (Math.min(left, right, top, bottom) > 5) return null;
    const row = Math.min(top, bottom) < Math.min(left, right);
    const before = row ? top < bottom : left < right;
    const edge = row ? (before ? rect.top : rect.bottom) : (before ? rect.left : rect.right);
    const $cell = view.state.doc.resolve(view.posAtDOM(cell, 0) + 1);
    for (let depth = $cell.depth; depth > 0; depth--) {
      if ($cell.node(depth).type.spec.tableRole !== "table") continue;
      const node = $cell.node(depth), pos = $cell.before(depth);
      const span = TableMap.get(node).findCell($cell.before(depth + 2) - pos - 1);
      const boundary = row ? (before ? span.top : span.bottom) : (before ? span.left : span.right);
      return { table, node, pos, row, edge, leading: boundary === 0, index: Math.max(0, boundary - 1) };
    }
    return null;
  };
  const restore = (current: Drag) => {
    if (current.row) return;
    current.table.style.cssText = current.tableStyle;
    current.table.querySelectorAll("col").forEach((col, i) => { col.style.cssText = current.columnStyles[i] ?? ""; });
  };
  const cleanup = () => {
    const current = drag;
    drag = null;
    delete line.dataset.resizingTable;
    if (current?.rowPreview) {
      current.rowPreview.remove();
      delete current.table.dataset.rowPreview;
    }
    if (current?.leading) current.wrapper.style.translate = current.translate;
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
    const { table, sizes, row, index, leading, scale } = drag;
    const rect = table.getBoundingClientRect();
    const origin = row ? rect.top : rect.left;
    const scroll = origin - drag.origin;
    const delta = (drag.pointerPos - drag.start - scroll) * (leading ? -1 : 1);
    const minimum = row ? 24 : minimumWidth;
    const prefix = sizes.slice(0, leading ? sizes.length : index + 1).reduce((sum, size) => sum + size, 0);
    const ratio = Math.max(1 + delta / prefix, Math.min(1, minimum / Math.min(...sizes)));
    drag.preview = sizes.map((size, i) => Math.round(scale ? size * ratio : i === index ? Math.max(Math.min(size, minimum), size + delta) : size));
    if (row) {
      const style = drag.rowPreview!;
      const selector = `table[data-row-preview="${drag.pointer}"] > tbody > tr`;
      style.textContent = drag.preview.map((height, i) => scale || i === index
        ? `${selector}:nth-child(${i + 1}) { height: ${height}px !important; }` : "").join("");
      // Content can hold a row taller than requested. Follow its actual edge.
      const resized = table.getBoundingClientRect();
      if (leading) drag.wrapper.style.translate = `0 ${drag.height - resized.height}px`;
      const rowRect = table.rows[index].getBoundingClientRect();
      drag.movement = (leading ? rowRect.top : rowRect.bottom) - drag.edge;
    } else {
      const cols = table.querySelectorAll("col");
      drag.preview.forEach((value, column) => { const col = cols[column]; if (col) { col.style.width = `${value}px`; col.style.minWidth = ""; } });
      const width = drag.preview.reduce((sum, value) => sum + value, 0);
      table.style.width = `${width}px`;
      table.style.minWidth = "";
      if (leading) {
        // Pin the opposite edge while dragging, then restore the saved
        // alignment on release. Translate only the overflow past the gutter.
        const offset = drag.offset + drag.width - width;
        table.style.marginLeft = `${Math.max(0, offset)}px`;
        drag.wrapper.style.translate = `${Math.min(0, offset)}px 0`;
      }
      const left = table.getBoundingClientRect().left;
      const edge = leading ? left : left + drag.preview.slice(0, index + 1).reduce((sum, value) => sum + value, 0);
      drag.movement = edge - drag.edge;
    }
    paint(drag);
    // Exclude the preview's own motion and any scroll clamping from the
    // pointer delta. Actual scrolling between moves still follows the pointer.
    const after = table.getBoundingClientRect();
    drag.origin += (row ? after.top : after.left) - origin;
  };
  const scroll = () => {
    if (drag) preview();
    else if (hovered) paint(null);
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!event.buttons) { cancel(); return; }
    drag.pointerPos = drag.row ? event.clientY : event.clientX;
    preview();
    event.preventDefault();
  };
  const finish = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    drag.pointerPos = drag.row ? event.clientY : event.clientX;
    preview();
    const current = cleanup();
    if (!current) return;
    restore(current);
    if (current.preview.every((width, i) => width === Math.round(current.sizes[i]))) return;
    const tr = view.state.tr;
    if (current.row) {
      current.node.forEach((row, offset, i) => {
        if (current.preview[i] !== Math.round(current.sizes[i])) {
          tr.setNodeMarkup(current.pos + 1 + offset, null, { ...row.attrs, height: current.preview[i] });
        }
      });
    } else {
      const map = TableMap.get(current.node);
      const seen = new Set<number>();
      map.map.forEach((offset, index) => {
        if (seen.has(offset)) return;
        seen.add(offset);
        const cell = current.node.nodeAt(offset);
        if (!cell) return;
        const column = index % map.width;
        tr.setNodeMarkup(current.pos + 1 + offset, null, { ...cell.attrs, colwidth: current.preview.slice(column, column + cell.attrs.colspan) });
      });
    }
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
          const sizes = border.row ? Array.from(border.table.rows, row => row.getBoundingClientRect().height) : measureColumns(border);
          if (!sizes.length || sizes.some(size => size <= 0)) return false;
          const rect = border.table.getBoundingClientRect();
          const wrapper = border.table.parentElement;
          if (!wrapper) return false;
          const offset = rect.left - wrapper.getBoundingClientRect().left + wrapper.scrollLeft;
          const start = border.row ? event.clientY : event.clientX;
          drag = { ...border, pointer: event.pointerId, start, pointerPos: start, origin: border.row ? rect.top : rect.left, movement: 0,
            sizes, preview: sizes.map(Math.round), scale: event.shiftKey, doc: view.state.doc,
            wrapper, offset, translate: wrapper.style.translate, width: rect.width, height: rect.height,
            rowPreview: border.row ? rowPreview(border.table, event.pointerId) : undefined,
            tableStyle: border.table.style.cssText, columnStyles: Array.from(border.table.querySelectorAll("col"), col => col.style.cssText) };
          if (!border.row) {
            border.table.style.marginLeft = `${offset}px`;
            border.table.style.marginRight = "0";
          }
          line.dataset.resizingTable = "";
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
