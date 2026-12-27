import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { DocxEditorRef } from "@stll/folio-react";
import { clickToPositionDom } from "@stll/folio-core/layout-bridge/dom/clickToPositionDom";
import { PAINTED_RANGE_SELECTOR, readPaintedEnd, readPaintedStart } from "@stll/folio-core/utils/paintedPositions";

// iPad text selection for Folio's painted pages. iOS text interaction binds to
// the hidden ProseMirror, so touches here drive its selection directly.
const LONG_PRESS_MS = 450;
const TAP_SLOP = 10;
const MULTI_TAP_MS = 350;
const EDGE = 56;

type Caret = { x: number; top: number; bottom: number };

/** The word (or, between words, the segment) around `pos`. */
export function wordAt(doc: PMNode, pos: number): { from: number; to: number } | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const start = $pos.start();
  const text = $pos.parent.textBetween(0, $pos.parent.content.size, undefined, "\ufffc");
  const offset = pos - start;
  const segments = Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(text));
  const hit = segments.find(s => s.isWordLike && s.index <= offset && offset <= s.index + s.segment.length)
    ?? segments.find(s => s.index <= offset && offset < s.index + s.segment.length);
  return hit && hit.segment.trim() ? { from: start + hit.index, to: start + hit.index + hit.segment.length } : null;
}

export function paragraphAt(doc: PMNode, pos: number): { from: number; to: number } | null {
  const $pos = doc.resolve(pos);
  return $pos.parent.isTextblock && $pos.parent.content.size ? { from: $pos.start(), to: $pos.end() } : null;
}

export function connectTouchSelection(host: HTMLElement, getEditor: () => DocxEditorRef | null) {
  const view = (): EditorView | null => getEditor()?.getEditorRef()?.getActiveView() ?? null;
  const root = () => getEditor()?.getScrollRoot() ?? null;
  const pages = () => root()?.querySelector<HTMLElement>(".paged-editor__pages") ?? null;
  const zoom = () => getEditor()?.getZoom() || 1;

  const layer = document.createElement("div");
  layer.className = "word-touch-selection";
  const handles = (["start", "end"] as const).map(side => {
    const handle = document.createElement("div");
    handle.className = `word-touch-handle word-touch-handle-${side}`;
    handle.dataset.side = side;
    handle.hidden = true;
    handle.append(document.createElement("span"));
    layer.append(handle);
    return handle;
  });
  const menu = document.createElement("div");
  menu.className = "word-touch-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  layer.append(menu);
  host.append(layer);

  const posAt = (x: number, y: number) => {
    const container = pages();
    if (!container) return null;
    const pos = clickToPositionDom(container, x, y, zoom());
    const doc = view()?.state.doc;
    return pos === null || !doc ? null : Math.max(0, Math.min(pos, doc.content.size));
  };

  const caretAt = (pos: number, prefer: "start" | "end"): Caret | null => {
    const container = pages();
    if (!container) return null;
    let found: HTMLElement | null = null;
    for (const span of container.querySelectorAll<HTMLElement>(`.layout-page-content span${PAINTED_RANGE_SELECTOR}`)) {
      const start = readPaintedStart(span), end = readPaintedEnd(span);
      if (start === undefined || end === undefined || pos < start || pos > end) continue;
      found = span;
      // At a run boundary the start handle belongs to the next run, the end to this one.
      if (prefer === "end" ? pos > start : pos < end) break;
    }
    if (!found) return null;
    const text = document.createTreeWalker(found, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
    const offset = pos - (readPaintedStart(found) ?? 0);
    if (!text || !text.length) {
      const rect = found.getBoundingClientRect();
      return { x: prefer === "end" ? rect.right : rect.left, top: rect.top, bottom: rect.bottom };
    }
    const range = document.createRange();
    const at = Math.max(0, Math.min(offset, text.length));
    const leading = at < text.length && !(prefer === "end" && at > 0);
    range.setStart(text, leading ? at : at - 1);
    range.setEnd(text, leading ? at + 1 : at);
    const rect = range.getBoundingClientRect();
    return { x: leading ? rect.left : rect.right, top: rect.top, bottom: rect.bottom };
  };

  let menuFor: string | null = null;
  let dragging = false;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  const key = (from: number, to: number) => `${from}:${to}`;

  const select = (anchor: number, head: number, showMenu: boolean) => {
    const v = view();
    if (!v) return;
    const selection = TextSelection.create(v.state.doc, anchor, head);
    if (!selection.eq(v.state.selection)) v.dispatch(v.state.tr.setSelection(selection));
    menuFor = showMenu ? key(selection.from, selection.to) : null;
    refresh();
  };

  const command = (label: string, run: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("role", "menuitem");
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("touchstart", event => event.stopPropagation(), { passive: true });
    button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); run(); });
    return button;
  };
  const clipboard = (action: "copy" | "cut") => {
    const v = view();
    if (!v) return;
    v.focus();
    document.execCommand(action);
    menuFor = null;
    refresh();
  };
  const paste = async () => {
    const v = view();
    if (!v) return;
    v.focus();
    menuFor = null;
    refresh();
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes("text/html")) { v.pasteHTML(await (await item.getType("text/html")).text()); return; }
      }
      for (const item of items) {
        if (item.types.includes("text/plain")) { v.pasteText(await (await item.getType("text/plain")).text()); return; }
      }
    } catch {
      const text = await navigator.clipboard.readText().catch(() => "");
      if (text) v.pasteText(text);
    }
  };
  const selectAll = () => {
    const v = view();
    if (!v) return;
    const doc = v.state.doc;
    select(TextSelection.atStart(doc).from, TextSelection.atEnd(doc).to, true);
  };

  const layoutMenu = (from: Caret, to: Caret, base: DOMRect, editable: boolean, empty: boolean) => {
    menu.replaceChildren(...[
      !empty && editable && command("Cut", () => clipboard("cut")),
      !empty && command("Copy", () => clipboard("copy")),
      editable && command("Paste", () => { void paste(); }),
      command("Select All", selectAll),
    ].filter((item): item is HTMLButtonElement => !!item));
    menu.hidden = false;
    const width = menu.offsetWidth, height = menu.offsetHeight;
    const sameLine = Math.abs(from.top - to.top) < 2;
    const center = sameLine ? (from.x + to.x) / 2 - base.left : base.width / 2;
    const left = Math.max(8, Math.min(base.width - width - 8, center - width / 2));
    const above = from.top - base.top - height - 18;
    const top = above >= 8 ? above : Math.min(base.height - height - 8, to.bottom - base.top + 18);
    menu.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  };

  function refresh() {
    const v = view();
    const selection = v?.state.selection;
    const base = host.getBoundingClientRect();
    const text = selection instanceof TextSelection && !v?.isDestroyed ? selection : null;
    if (!text || (text.empty && menuFor !== key(text.from, text.to))) {
      handles.forEach(handle => { handle.hidden = true; });
      menu.hidden = true;
      menuFor = null;
      return;
    }
    const from = caretAt(text.from, "start"), to = caretAt(text.to, "end");
    if (!from || !to) { handles.forEach(handle => { handle.hidden = true; }); menu.hidden = true; return; }
    if (text.empty) handles.forEach(handle => { handle.hidden = true; });
    else ([from, to] as const).forEach((caret, index) => {
      const handle = handles[index];
      handle.hidden = false;
      handle.style.transform = `translate(${caret.x - base.left}px, ${caret.top - base.top}px)`;
      handle.style.height = `${caret.bottom - caret.top}px`;
    });
    if (dragging || scrollTimer || menuFor !== key(text.from, text.to)) { menu.hidden = true; return; }
    layoutMenu(from, to, base, v?.editable ?? false, text.empty);
  }

  // Long press, double tap and triple tap on the pages.
  let press: { x: number; y: number; timer: ReturnType<typeof setTimeout> | null; pressed: boolean; anchor: number | null; count: number } | null = null;
  let lastTap = { time: 0, x: 0, y: 0, count: 0 };
  // Tapping the caret again opens the edit menu there, as in iOS text fields.
  let caretBeforeTap: number | null = null;
  let menuBeforeTap = false;
  const selectionTarget = (target: EventTarget | null) => {
    const element = target instanceof Element ? target : null;
    return !!element?.closest(".layout-page") && !element.closest("img, a[href], .layout-table-resize-handle, .layout-table-row-resize-handle, .layout-table-edge-handle-bottom, .layout-table-edge-handle-right, .hf-inline-editor");
  };
  const touchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1 || !selectionTarget(event.target)) { cancelPress(); return; }
    const touch = event.touches[0];
    const now = event.timeStamp;
    const repeat = now - lastTap.time < MULTI_TAP_MS && Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y) < 30;
    const current = { x: touch.clientX, y: touch.clientY, timer: null as ReturnType<typeof setTimeout> | null, pressed: false, anchor: null as number | null, count: repeat ? lastTap.count + 1 : 1 };
    current.timer = setTimeout(() => {
      current.timer = null;
      const pos = posAt(current.x, current.y);
      if (pos === null) return;
      const v = view();
      if (!v) return;
      current.pressed = true;
      const word = wordAt(v.state.doc, pos);
      current.anchor = word ? word.from : pos;
      if (word) select(word.from, word.to, false);
      else select(pos, pos, false);
    }, LONG_PRESS_MS);
    press = current;
    const selection = view()?.state.selection;
    caretBeforeTap = selection?.empty ? selection.from : null;
    menuBeforeTap = !menu.hidden;
  };
  const cancelPress = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
  };
  const touchMove = (event: TouchEvent) => {
    if (!press) return;
    const touch = event.touches[0];
    if (!press.pressed) {
      if (Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > TAP_SLOP) cancelPress();
      return;
    }
    // A held press keeps extending its word, like a long press on iOS text.
    event.preventDefault();
    dragging = true;
    const pos = posAt(touch.clientX, touch.clientY);
    const v = view();
    if (pos === null || !v || press.anchor === null) return;
    const word = wordAt(v.state.doc, pos);
    const head = pos >= press.anchor ? Math.max(pos, word?.to ?? pos) : Math.min(pos, word?.from ?? pos);
    const start = wordAt(v.state.doc, press.anchor);
    const anchor = head >= press.anchor ? press.anchor : start?.to ?? press.anchor;
    if (head !== anchor) select(anchor, head, false);
  };
  const touchEnd = (event: TouchEvent) => {
    const current = press;
    cancelPress();
    if (!current) return;
    const touch = event.changedTouches[0];
    if (current.pressed) {
      event.preventDefault();
      dragging = false;
      lastTap = { time: 0, x: 0, y: 0, count: 0 };
      showMenuForSelection();
      return;
    }
    lastTap = { time: event.timeStamp, x: touch.clientX, y: touch.clientY, count: current.count };
    if (current.count < 2) {
      const before = caretBeforeTap, open = menuBeforeTap;
      // Folio places the caret from the mouse events that follow this touch.
      if (before !== null) setTimeout(() => {
        const selection = view()?.state.selection;
        if (!open && selection?.empty && selection.from === before) { menuFor = key(before, before); refresh(); }
      }, 150);
      return;
    }
    if (multiTap(current.x, current.y, current.count)) event.preventDefault();
  };
  // Double tap selects a word, triple tap its paragraph.
  const multiTap = (x: number, y: number, count: number) => {
    const pos = posAt(x, y);
    const v = view();
    if (pos === null || !v) return false;
    const range = count === 2 ? wordAt(v.state.doc, pos) : paragraphAt(v.state.doc, pos);
    if (!range) return false;
    if (count >= 3) lastTap.count = 0;
    v.focus();
    select(range.from, range.to, true);
    return true;
  };
  const showMenuForSelection = () => {
    const v = view();
    if (!v) return;
    v.focus();
    const { from, to } = v.state.selection;
    menuFor = key(from, to);
    refresh();
  };

  // Handles: drag either end, scrolling near the top or bottom edge.
  let drag: { handle: HTMLElement; fixed: number; dx: number; dy: number; x: number; y: number; startX: number; startY: number; moved: boolean; frame: number | null; id: number } | null = null;
  const handleStart = (event: TouchEvent) => {
    const handle = (event.currentTarget as HTMLElement);
    const v = view();
    if (!v || event.touches.length !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    const touch = event.changedTouches[0];
    const { from, to } = v.state.selection;
    const side = handle.dataset.side;
    const caret = caretAt(side === "start" ? from : to, side === "start" ? "start" : "end");
    if (!caret) return;
    const mid = (caret.top + caret.bottom) / 2;
    drag = { handle, fixed: side === "start" ? to : from, dx: caret.x - touch.clientX, dy: mid - touch.clientY, x: touch.clientX, y: touch.clientY, startX: touch.clientX, startY: touch.clientY, moved: false, frame: null, id: touch.identifier };
    dragging = true;
    refresh();
  };
  const dragTo = () => {
    if (!drag) return;
    const pos = posAt(drag.x + drag.dx, drag.y + drag.dy);
    if (pos === null || pos === drag.fixed) return;
    const v = view();
    if (!v) return;
    const { anchor, head } = v.state.selection;
    if (anchor !== drag.fixed || head !== pos) select(drag.fixed, pos, false);
  };
  const autoScroll = () => {
    if (!drag) return;
    drag.frame = null;
    const scroller = root();
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const speed = drag.y < rect.top + EDGE ? -(rect.top + EDGE - drag.y) / 3 : drag.y > rect.bottom - EDGE ? (drag.y - rect.bottom + EDGE) / 3 : 0;
    if (!speed) return;
    const before = scroller.scrollTop;
    scroller.scrollTop += Math.max(-24, Math.min(24, speed));
    if (scroller.scrollTop !== before) dragTo();
    drag.frame = requestAnimationFrame(autoScroll);
  };
  const handleMove = (event: TouchEvent) => {
    if (!drag) return;
    const touch = Array.from(event.changedTouches).find(item => item.identifier === drag?.id);
    if (!touch) return;
    event.preventDefault();
    drag.x = touch.clientX; drag.y = touch.clientY;
    if (!drag.moved && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < TAP_SLOP) return;
    drag.moved = true;
    dragTo();
    if (drag.frame === null) drag.frame = requestAnimationFrame(autoScroll);
  };
  const handleEnd = (event: TouchEvent) => {
    if (!drag || !Array.from(event.changedTouches).some(item => item.identifier === drag?.id)) return;
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    const tap = drag.moved ? null : drag;
    drag = null;
    dragging = false;
    // A still tap on a handle overlaps the text: count it toward a triple tap.
    if (tap) {
      const repeat = event.timeStamp - lastTap.time < MULTI_TAP_MS && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 30;
      const count = repeat ? lastTap.count + 1 : 1;
      lastTap = { time: event.timeStamp, x: tap.x, y: tap.y, count };
      if (count >= 2 && multiTap(tap.x, tap.y, count)) return;
    }
    showMenuForSelection();
  };
  handles.forEach(handle => handle.addEventListener("touchstart", handleStart, { passive: false }));

  // iOS hides the edit menu while the page scrolls and brings it back after.
  const scrolled = () => {
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { scrollTimer = null; refresh(); }, 250);
    refresh();
  };

  let frame: number | null = null;
  const schedule = () => { if (frame === null) frame = requestAnimationFrame(() => { frame = null; refresh(); }); };
  let off: (() => void) | undefined;
  const scroller = root();
  scroller?.addEventListener("scroll", scrolled, { passive: true });
  host.addEventListener("touchstart", touchStart, { passive: true, capture: true });
  window.addEventListener("touchmove", handleMove, { passive: false });
  window.addEventListener("touchend", handleEnd);
  window.addEventListener("touchcancel", handleEnd);
  host.addEventListener("touchmove", touchMove, { passive: false, capture: true });
  host.addEventListener("touchend", touchEnd, { passive: false, capture: true });
  host.addEventListener("touchcancel", cancelPress, { capture: true });
  window.addEventListener("resize", schedule);
  const folio = getEditor()?.getEditor();
  if (folio) off = folio.on("layoutComplete", schedule);
  return {
    refresh: schedule,
    dispose() {
      cancelPress();
      if (frame !== null) cancelAnimationFrame(frame);
      if (scrollTimer) clearTimeout(scrollTimer);
      off?.();
      scroller?.removeEventListener("scroll", scrolled);
      host.removeEventListener("touchstart", touchStart, { capture: true });
      window.removeEventListener("touchmove", handleMove);
      window.removeEventListener("touchend", handleEnd);
      window.removeEventListener("touchcancel", handleEnd);
      host.removeEventListener("touchmove", touchMove, { capture: true });
      host.removeEventListener("touchend", touchEnd, { capture: true });
      host.removeEventListener("touchcancel", cancelPress, { capture: true });
      window.removeEventListener("resize", schedule);
      layer.remove();
    },
  };
}
