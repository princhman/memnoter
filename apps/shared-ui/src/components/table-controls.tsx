import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { autoUpdate, computePosition, shift } from "@floating-ui/dom";
import { TableMap } from "@tiptap/pm/tables";
import type { Editor } from "@tiptap/react";
import { Plus } from "lucide-react";
import { tableActionPlacement, tableViewport } from "@/lib/table-viewport";
import { selectedTable } from "@/lib/table-alignment";
import { TableBubbleActions } from "@/components/table-bubble-actions";
import { IconTooltip } from "@/components/icon-tooltip";

type Targets = { edges: HTMLTableElement | null; toolbar: HTMLTableElement | null };

function visibleTable(table: HTMLTableElement) {
  if (!table.isConnected || !table.getClientRects().length) return null;
  const rect = table.getBoundingClientRect();
  // Keep the controls within the note pane. The table wrapper only clips horizontally.
  const clip = tableViewport(table, true);
  const left = Math.max(rect.left, clip.left);
  const right = Math.min(rect.right, clip.right);
  const top = Math.max(rect.top, clip.top);
  const bottom = Math.min(rect.bottom, clip.bottom);
  return right > left && bottom > top ? { left, right, top, bottom, clip } : null;
}

function paneRight(layer: HTMLElement) {
  for (let parent = layer.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowX === "visible") continue;
    return parent.getBoundingClientRect().left + parent.clientLeft + parent.clientWidth;
  }
  return window.innerWidth;
}

// Lives outside contenteditable: these controls never enter copied HTML or Yjs.
export function TableControls({ editor, notesShortcuts }: { editor: Editor; notesShortcuts: boolean }) {
  const [targets, setTargets] = useState<Targets>({ edges: null, toolbar: null });
  const overlay = useRef<HTMLDivElement>(null);
  const edges = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (editor.isDestroyed) return;
    const root = editor.view.dom;
    let hovered: HTMLTableElement | null = null;
    let current: Targets | undefined;
    const update = () => {
      if (editor.isDestroyed) return;
      const focused = editor.view.hasFocus() || overlay.current?.contains(document.activeElement);
      const selected = editor.isEditable && focused ? selectedTable(editor) : null;
      const next = {
        edges: editor.isEditable && hovered?.isConnected ? hovered : selected,
        toolbar: editor.state.selection.empty ? selected : null,
      };
      if (current && next.edges === current.edges && next.toolbar === current.toolbar) return;
      current = next;
      setTargets(next);
    };
    const over = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // Don't retarget a focused button when the pointer crosses another table.
      if (overlay.current?.contains(target) || overlay.current?.contains(document.activeElement)) return;
      const table = root.contains(target) ? target.closest("table") : null;
      if (table === hovered) return;
      if (!table && hovered) {
        const bounds = visibleTable(hovered);
        if (bounds) {
          const { left, right, top, bottom } = bounds;
          const { clientX: x, clientY: y } = event;
          // Keep the edge reachable while crossing the resize gutter.
          if (x >= left && x <= right && y >= bottom && y <= bottom + 24) return;
          if (y >= top && y <= bottom && x >= right && x <= right + 24) return;
        }
      }
      hovered = table;
      update();
    };
    const leave = () => {
      if (overlay.current?.contains(document.activeElement)) return;
      hovered = null;
      update();
    };
    const blurControls = (event: FocusEvent) => {
      const controls = overlay.current;
      if (!(event.target instanceof Node) || !controls?.contains(event.target)) return;
      if (event.relatedTarget instanceof Node && controls.contains(event.relatedTarget)) return;
      hovered = null;
      update();
    };
    editor.on("transaction", update).on("update", update).on("focus", update).on("blur", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", blurControls);
    document.addEventListener("pointermove", over);
    document.addEventListener("pointerleave", leave);
    update();
    return () => {
      editor.off("transaction", update).off("update", update).off("focus", update).off("blur", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", blurControls);
      document.removeEventListener("pointermove", over);
      document.removeEventListener("pointerleave", leave);
    };
  }, [editor]);

  useLayoutEffect(() => {
    const table = targets.edges;
    const layer = overlay.current;
    const element = edges.current;
    if (!table || !layer || !element) return;
    // The layer scrolls with the editor. Only clipping at the pane or table
    // wrapper needs to change the buttons' positions as the user scrolls.
    return autoUpdate(table, layer, () => {
      const bounds = visibleTable(table);
      element.hidden = !bounds;
      if (!bounds) return;
      const { top, bottom, clip } = bounds;
      const left = Math.max(bounds.left, 8);
      const right = Math.min(bounds.right, window.innerWidth - 24);
      if (right <= left) { element.hidden = true; return; }
      const origin = layer.getBoundingClientRect();
      // The button scrolls with the note, so passing the pane's edge would make the whole note scroll sideways.
      const space = Math.max(0, paneRight(layer) - right);
      const gap = Math.min(6, Math.max(2, space - 18));
      const { rowTop } = tableActionPlacement(top, bottom, clip.bottom, undefined, { viewportTop: clip.top });
      element.style.setProperty("--table-top", `${top - origin.top}px`);
      element.style.setProperty("--table-height", `${bottom - top}px`);
      element.style.setProperty("--table-left", `${left - origin.left}px`);
      element.style.setProperty("--table-width", `${right - left}px`);
      element.style.setProperty("--table-column-left", `${right + gap - origin.left}px`);
      element.style.setProperty("--table-column-width", `${Math.max(0, Math.min(18, space - gap))}px`);
      element.style.setProperty("--table-row-top", `${rowTop - origin.top}px`);
    });
  }, [targets.edges]);

  useLayoutEffect(() => {
    const table = targets.toolbar;
    const element = toolbar.current;
    if (!table || !element) return;
    let revision = 0;
    element.style.visibility = "hidden";
    const place = () => {
      const request = ++revision;
      const bounds = visibleTable(table);
      if (!bounds) { element.style.visibility = "hidden"; return; }
      const { left, right, top, bottom, clip } = bounds;
      element.style.maxWidth = `${Math.max(0, clip.right - clip.left - 16)}px`;
      const caretBottom = editor.isDestroyed ? undefined : editor.view.coordsAtPos(editor.state.selection.head).bottom;
      const { toolbarTop, above } = tableActionPlacement(top, bottom, clip.bottom, caretBottom, {
        viewportTop: clip.top,
        toolbarHeight: element.getBoundingClientRect().height,
      });
      // Use the table edge (or the dock above Add row) as the floating anchor.
      const anchor = {
        contextElement: table,
        getBoundingClientRect: () => new DOMRect(left, toolbarTop, right - left, 0),
      };
      void computePosition(anchor, element, {
        strategy: "absolute",
        placement: above ? "top-start" : "bottom-start",
        middleware: [shift({
          boundary: [],
          rootBoundary: { x: clip.left, y: clip.top, width: clip.right - clip.left, height: clip.bottom - clip.top },
          padding: 8,
        })],
      }).then(({ x, y }) => {
        if (request !== revision) return;
        Object.assign(element.style, { left: `${x}px`, top: `${y}px`, visibility: "visible" });
      });
    };
    const stop = autoUpdate(table, element, place);
    // Move off the edited line when the caret reaches a docked toolbar.
    editor.on("selectionUpdate", place);
    return () => { revision++; editor.off("selectionUpdate", place); stop(); };
  }, [editor, targets.toolbar]);

  const append = (column: boolean) => {
    const table = targets.edges;
    if (!table?.isConnected || !editor.isEditable) return;
    const pos = editor.view.posAtDOM(table, 0);
    const $pos = editor.state.doc.resolve(pos);
    const depth = $pos.node().type.name === "table" ? $pos.depth : $pos.depth + 1;
    const node = $pos.node(depth);
    // TableMap handles merged cells and cells containing only block images.
    const map = TableMap.get(node);
    const lastCell = $pos.start(depth) + map.map[map.map.length - 1];
    editor.chain().focus().setCellSelection({ anchorCell: lastCell })[column ? "addColumnAfter" : "addRowAfter"]().run();
  };

  if (editor.isDestroyed || (!targets.edges && !targets.toolbar)) return null;
  const parent = editor.view.dom.parentElement;
  if (!parent) return null;
  return createPortal(<div ref={overlay} className="note-table-controls" data-table-controls onMouseDown={event => event.preventDefault()}>
    {targets.edges && <div ref={edges}>
      <IconTooltip label="Add column">
        <button type="button" className="table-edge table-edge-column bg-muted text-muted-foreground hover:bg-control-accent/15 hover:text-link focus-visible:bg-control-accent/15 focus-visible:text-link focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring" aria-label="Add column" onClick={() => append(true)}><Plus size={14} /></button>
      </IconTooltip>
      <IconTooltip label="Add row" hint="Tab in last cell">
        <button type="button" className="table-edge table-edge-row bg-muted text-muted-foreground hover:bg-control-accent/15 hover:text-link focus-visible:bg-control-accent/15 focus-visible:text-link focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring" aria-label="Add row" onClick={() => append(false)}><Plus size={14} /></button>
      </IconTooltip>
    </div>}
    {targets.toolbar && <div ref={toolbar} role="toolbar" aria-label="Table actions" className="table-caret-toolbar max-h-[min(4.5rem,45dvh)] overflow-y-auto overscroll-contain floating-surface bg-popover text-popover-foreground shadow-md">
      <TableBubbleActions editor={editor} notesShortcuts={notesShortcuts} />
    </div>}
  </div>, parent);
}
