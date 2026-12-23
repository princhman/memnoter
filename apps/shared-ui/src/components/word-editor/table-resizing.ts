import { toast } from "sonner";
import { IS_IOS } from "@/lib/platform";
import { renderAllPagesNow } from "@stll/folio-core/layout-painter/renderPage";
import type { EditorView } from "@tiptap/pm/view";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";
import { readTableResizeHandle } from "@stll/folio-core/layout-painter/renderTable";
import { readPaintedStart } from "@stll/folio-core/utils/paintedPositions";
import {
  MIN_CELL_WIDTH_TWIPS, MIN_ROW_HEIGHT_TWIPS, TWIPS_PER_PIXEL,
  rightEdgeResizeCommand, rowResizeCommand, tableGridResizeCommand,
} from "@stll/folio-core/prosemirror/tableResize";

// Word paints absolutely positioned cells. Move their edges, including both
// ends of merged cells, without scaling the text or editing the document.
function columnPreview(table: HTMLElement, sizes: number[], leading: boolean) {
  const left = table.style.left;
  const width = table.style.width;
  const handles = Array.from(table.querySelectorAll<HTMLElement>(":scope > .layout-table-resize-handle, :scope > .layout-table-edge-handle-right"));
  const rtl = handles.some(handle => handle.dataset.bidi === "true");
  const toEdges = (values: number[]) => {
    const edges = [0];
    for (const value of rtl ? [...values].reverse() : values) edges.push(edges[edges.length - 1] + value / TWIPS_PER_PIXEL);
    return edges;
  };
  const original = toEdges(sizes);
  const nearest = (x: number) => original.reduce((best, edge, i) =>
    Math.abs(x - edge) < Math.abs(x - original[best]) ? i : best, 0);
  const cells = Array.from(table.querySelectorAll<HTMLElement>(".layout-table-cell, .layout-table-cell-bottom-border"))
    .filter(cell => cell.closest(".layout-table") === table)
    .map(cell => {
      const { left, width } = cell.style;
      const x = parseFloat(left), w = parseFloat(width);
      return { cell, left, width, x, w, from: nearest(x), to: nearest(x + w) };
    });
  const grips = handles.map(handle => ({
    handle, left: handle.style.left, edge: nearest(parseFloat(handle.style.left) + 3),
  }));
  return {
    paint(values: number[]) {
      const shifts = toEdges(values).map((edge, i) => edge - original[i]);
      if (leading) table.style.left = `${(parseFloat(left) || 0) - shifts[sizes.length]}px`;
      table.style.width = `${parseFloat(width) + shifts[sizes.length]}px`;
      for (const { cell, x, w, from, to } of cells) {
        cell.style.left = `${x + shifts[from]}px`;
        cell.style.width = `${Math.max(0, w + shifts[to] - shifts[from])}px`;
      }
      for (const { handle, left, edge } of grips) handle.style.left = `${parseFloat(left) + shifts[edge]}px`;
    },
    restore() {
      table.style.left = left;
      table.style.width = width;
      for (const { cell, left, width } of cells) {
        cell.style.left = left;
        cell.style.width = width;
      }
      for (const { handle, left } of grips) handle.style.left = left;
    },
  };
}

// Keep the opposite edge still while dragging. Folio reapplies paragraph
// flow and the table's alignment when the user releases the pointer.
function rowPreview(table: HTMLElement, sizes: number[], leading: boolean) {
  const { height, top } = table.style;
  const first = Number(table.dataset.fromRow);
  const end = Number(table.dataset.toRow);
  const rows = Array.from(table.querySelectorAll<HTMLElement>(".layout-table-row"))
    .filter(row => row.closest(".layout-table") === table)
    .map(row => {
      const index = Number(row.dataset.rowIndex);
      const cells = Array.from(row.children).filter((el): el is HTMLElement =>
        el instanceof HTMLElement && el.matches(".layout-table-cell, .layout-table-cell-bottom-border"))
        .map(cell => ({ cell, height: cell.style.height, span: Number(cell.dataset.rowSpan || 1) }));
      return { row, index, cells, top: row.style.top, height: row.style.height };
    });
  const handles = Array.from(table.querySelectorAll<HTMLElement>(":scope > .layout-table-row-resize-handle, :scope > .layout-table-edge-handle-bottom"))
    .map(handle => ({ handle, index: Number(handle.dataset.rowIndex), top: handle.style.top }));
  return {
    paint(values: number[]) {
      const shifts = [0];
      values.forEach((value, i) => shifts.push(shifts[i] + (value - sizes[i]) / TWIPS_PER_PIXEL));
      const growth = shifts[end] - shifts[first];
      table.style.height = `${parseFloat(height) + growth}px`;
      if (leading) table.style.top = `${(parseFloat(top) || 0) - growth}px`;
      for (const item of rows) {
        const { row, index, cells } = item;
        row.style.top = `${parseFloat(item.top) + shifts[index] - shifts[first]}px`;
        row.style.height = `${parseFloat(item.height) + shifts[index + 1] - shifts[index]}px`;
        for (const { cell, height, span } of cells) {
          cell.style.height = `${Math.max(0, parseFloat(height) + shifts[Math.min(index + span, end)] - shifts[index])}px`;
        }
      }
      for (const { handle, index, top } of handles) handle.style.top = `${parseFloat(top) + shifts[index + 1] - shifts[first]}px`;
    },
    restore() {
      Object.assign(table.style, { top, height });
      for (const item of rows) {
        Object.assign(item.row.style, { top: item.top, height: item.height });
        for (const { cell, height } of item.cells) cell.style.height = height;
      }
      for (const { handle, top } of handles) handle.style.top = top;
    },
  };
}

// Each fragment paints a full row height even when a page clips that row.
// Count repeated headers and split rows once, skipping nested tables.
function paintedRows(table: HTMLElement, count: number, scale: boolean) {
  const rows = new Map<number, HTMLElement>();
  const collect = (fragment: HTMLElement) => {
    for (const row of fragment.querySelectorAll<HTMLElement>(".layout-table-row")) {
      if (row.closest(".layout-table") !== fragment) continue;
      const index = Number(row.dataset.rowIndex);
      if (!rows.has(index)) rows.set(index, row);
    }
  };
  collect(table);
  const pages = table.closest<HTMLElement>(".paged-editor__pages");
  if (scale && rows.size < count && pages && table.dataset.blockId) {
    renderAllPagesNow(pages);
    for (const fragment of pages.querySelectorAll<HTMLElement>(`.layout-table[data-block-id="${CSS.escape(table.dataset.blockId)}"]`)) {
      if (fragment !== table && readPaintedStart(fragment) === readPaintedStart(table)) collect(fragment);
    }
  }
  return rows;
}

// Preview outside the painted fragment, which clips everything at its old edges.
// Commit one document edit on release, leaving the content untouched on cancel.
export function connectTableResizing(host: Element, view: EditorView, schedulePlacement: () => void) {
  let cancelDrag: (() => void) | undefined;
  let hovered: HTMLElement | undefined;
  const clearHover = () => {
    if (hovered) delete hovered.dataset.wordResizeEdge;
    hovered = undefined;
  };
  const leadingEdge = (table: HTMLElement, event: MouseEvent, rect: DOMRect, zoom: number) => {
    if (event.target !== table) return;
    if (table.dataset.fromRow === "0" && event.clientY <= rect.top + 5 * zoom) return "top";
    if (event.clientX <= rect.left + 5 * zoom) return "left";
  };
  const hover = (event: Event) => {
    const table = event.target;
    if (cancelDrag || !(event instanceof MouseEvent) || !(table instanceof HTMLElement)
      || !table.matches(".layout-table") || !view.editable) return clearHover();
    const rect = table.getBoundingClientRect();
    const edge = leadingEdge(table, event, rect, rect.width / (parseFloat(table.style.width) || table.offsetWidth));
    if (!edge) return clearHover();
    if (table !== hovered) clearHover();
    hovered = table;
    if (table.dataset.wordResizeEdge !== edge) table.dataset.wordResizeEdge = edge;
  };
  const start = (event: Event) => {
    if (!(event instanceof MouseEvent) || event.button !== 0 || !(event.target instanceof HTMLElement)) return;
    const touch = event instanceof PointerEvent;
    if (touch && (!event.isPrimary || event.pointerType !== "touch")) return;
    const handle = event.target;
    const table = handle.closest<HTMLElement>(".layout-table");
    if (!table || !view.editable) return;
    const rect = table.getBoundingClientRect();
    const zoom = rect.width / (parseFloat(table.style.width) || table.offsetWidth);
    // The top and left hit areas are pseudo-elements on the table itself.
    const edge = touch ? undefined : leadingEdge(table, event, rect, zoom);
    const top = edge === "top";
    const left = edge === "left";
    const leading = top || left;
    const geometry = leading ? null : readTableResizeHandle(handle);
    if (!leading && !geometry) return;
    const row = top || geometry?.axis === "row";
    const pmStart = leading ? readPaintedStart(table) : geometry?.pmStart;
    const doc = view.state.doc;
    if (pmStart === undefined) return;
    const node = doc.nodeAt(pmStart);
    if (node?.type.name !== "table") return;
    const index = geometry?.index ?? 0;
    const grip = handle.getBoundingClientRect();
    if (!(zoom > 0)) return;
    const units = TWIPS_PER_PIXEL / zoom;
    // Folio adds cell insets to the stored row minimum. Only apply the drag
    // delta to that minimum, or every release adds the borders again.
    const scale = event.shiftKey;
    const rows = row ? paintedRows(table, node.childCount, scale) : null;
    if (scale && rows && rows.size !== node.childCount) {
      // Never pass estimated sizes to a whole-table resize.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const insets: number[] = [];
    const sizes: number[] = row ? Array.from({ length: node.childCount }, (_, i) => {
      const painted = rows?.get(i);
      const stored = node.child(i).attrs.height;
      const measured = geometry ? Math.round(geometry.rowHeights[i] * TWIPS_PER_PIXEL)
        : painted ? Math.round(painted.getBoundingClientRect().height * units) : stored || 360;
      let padding = 0;
      for (const cell of painted?.querySelectorAll<HTMLElement>(":scope > .layout-table-cell") ?? []) {
        const style = getComputedStyle(cell);
        padding = Math.max(padding, parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
          + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth));
      }
      const limit = Math.ceil(padding * TWIPS_PER_PIXEL);
      insets[i] = stored && measured >= stored && measured - stored <= limit + 1 ? measured - stored : limit;
      return measured;
    }) : geometry ? geometry.columnWidths.map(width => Math.round(width * TWIPS_PER_PIXEL)) : node.attrs.columnWidths;
    if (!sizes?.[index] || !sizes.every(value => Number.isFinite(value) && value > 0)) return;
    event.preventDefault();
    event.stopPropagation();
    clearHover();
    cancelDrag?.();
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const direction = leading ? -1 : 1;
    const affected = leading && scale ? sizes.length : index + 1;
    const prefix = sizes.slice(0, affected).reduce((sum, size) => sum + size, 0);
    const minimum = row ? MIN_ROW_HEIGHT_TWIPS : MIN_CELL_WIDTH_TWIPS;
    const content = table.closest(".layout-page-content")?.getBoundingClientRect();
    const alignment = node.attrs.justification;
    const space = !content ? Infinity
      : alignment === "right" || alignment === "end" ? rect.left - content.left
      : alignment === "center" ? 2 * Math.min(rect.left - content.left, content.right - rect.right)
      : content.right - rect.right;
    const room = row ? Infinity : Math.max(0, Math.floor(space * units));
    // Grid commands validate stored row minima, excluding the painted insets.
    // A click without movement must not enlarge an imported undersized grid.
    const minRatio = sizes.reduce((ratio, size, i) =>
      Math.max(ratio, Math.min(1, (minimum + (row ? insets[i] : 0)) / size)), 0);
    const live = row ? rowPreview(table, sizes, leading) : columnPreview(table, sizes, leading);
    const guide = document.createElement("div");
    guide.className = "table-column-resize-handle";
    guide.dataset.resizingTable = "";
    Object.assign(guide.style, {
      width: row ? `${rect.width}px` : "2px", height: row ? "2px" : `${rect.height}px`,
      left: `${row ? rect.left : (left ? rect.left : grip.left + grip.width / 2) - 1}px`,
      top: `${row ? (top ? rect.top : grip.top + grip.height / 2) - 1 : rect.top}px`,
    });
    document.body.append(guide);
    let preview = sizes;
    // Anchor to the page because the preview moves the table's leading edges.
    const page = table.closest(".layout-page") ?? table.parentElement ?? host;
    const origin = page.getBoundingClientRect();
    let pointer = event;
    const refresh = () => {
      if (!table.isConnected) { cleanup(); return; }
      const current = page.getBoundingClientRect();
      const dx = current.left - origin.left, dy = current.top - origin.top;
      const delta = Math.round(direction * (row ? pointer.clientY - event.clientY - dy : pointer.clientX - event.clientX - dx) * units);
      const ratio = Math.max(minRatio, Math.min(1 + room / total, 1 + delta / prefix));
      let offset = 0;
      preview = sizes.map((size, i) => {
        if (!scale) return i === index ? Math.max(Math.min(minimum, size), size + Math.min(room, delta)) : size;
        const start = Math.round(offset * ratio);
        offset += size;
        return Math.round(offset * ratio) - start;
      });
      live.paint(preview);
      schedulePlacement();
      const distance = direction * (preview.slice(0, affected).reduce((sum, size) => sum + size, 0) - prefix) / units;
      guide.style.transform = `translate(${dx + (row ? 0 : distance)}px, ${dy + (row ? distance : 0)}px)`;
    };
    const moveEvent = touch ? "pointermove" : "mousemove";
    const finishEvent = touch ? "pointerup" : "mouseup";
    const ownsPointer = (e: MouseEvent) => !touch || (e instanceof PointerEvent && e.pointerId === event.pointerId);
    const move = (e: MouseEvent) => {
      if (!ownsPointer(e)) return;
      pointer = e;
      refresh();
    };
    const cleanup = () => {
      live.restore();
      schedulePlacement();
      guide.remove();
      window.removeEventListener("scroll", refresh, true);
      window.removeEventListener(moveEvent, move);
      window.removeEventListener(finishEvent, finish);
      if (touch) window.removeEventListener("pointercancel", cancelPointer);
      window.removeEventListener("blur", cleanup);
      window.removeEventListener("keydown", key, true);
      cancelDrag = undefined;
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") cleanup(); };
    const cancelPointer = (e: PointerEvent) => { if (ownsPointer(e)) cleanup(); };
    const finish = (e: MouseEvent) => {
      if (!ownsPointer(e)) return;
      move(e);
      if (!cancelDrag) return;
      cleanup();
      if (view.isDestroyed || view.state.doc !== doc || preview.every((size, i) => size === sizes[i])) return;
      const heights = row ? preview.map((value, i) => Math.max(1, value - insets[i])) : [];
      if (scale) {
        const grid = row ? { pmStart, rowHeights: heights } : { pmStart, columnWidths: preview };
        if (!executeEditorCommand(view, tableGridResizeCommand(grid))) {
          toast.error("Could not scale the whole table. Try resizing one row or column.");
        }
        return;
      }
      executeEditorCommand(view, row
        ? rowResizeCommand({ pmStart, rowIdx: index, newHeight: heights[index] })
        : rightEdgeResizeCommand({ pmStart, colIdx: index, newWidth: preview[index] }));
    };
    cancelDrag = cleanup;
    window.addEventListener("scroll", refresh, true);
    window.addEventListener(moveEvent, move);
    window.addEventListener(finishEvent, finish);
    if (touch) window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("blur", cleanup);
    window.addEventListener("keydown", key, true);
  };
  host.addEventListener("mousedown", start, true);
  if (IS_IOS) host.addEventListener("pointerdown", start, true);
  host.addEventListener("mousemove", hover, true);
  host.addEventListener("mouseleave", clearHover);
  host.addEventListener("scroll", clearHover, true);
  return () => {
    clearHover();
    cancelDrag?.();
    host.removeEventListener("mousedown", start, true);
    if (IS_IOS) host.removeEventListener("pointerdown", start, true);
    host.removeEventListener("mousemove", hover, true);
    host.removeEventListener("mouseleave", clearHover);
    host.removeEventListener("scroll", clearHover, true);
  };
}
