import { useEditorHost } from "@/lib/editor-host-context";
import { beginHostNavigation, editorHost } from "@/lib/editor-host";
import { TOC_ID_ATTRIBUTE, UNTITLED_SECTION, outline, outlineBlocks } from "../lib/outline.ts";
import { headingNumbers } from "@/lib/heading-numbering";
import { surfaceClass } from "@/components/ui/surface";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  Fragment,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Editor } from "@tiptap/core";
import type {
  TableOfContentData,
  TableOfContentDataItem,
} from "@tiptap/extension-table-of-contents";
import type { Node as PMNode } from "@tiptap/pm/model";
import { useEditorState } from "@tiptap/react";
import { createStore, useSelector } from "@tanstack/react-store";
import { renderLatex } from "@/lib/latex-render";
import { ChevronDown, ChevronLeft, ChevronRight, Maximize2, Scan } from "lucide-react";
import { getFocusedSectionRange, showWholeNote } from "@/lib/section-focus";
import { getFoldedRanges } from "@/lib/heading-fold";
import { appStore, moduleNavigationPreference } from "@/lib/store";

export type TocStore = ReturnType<typeof createTocStore>;

export function createTocStore() {
  return createStore<TableOfContentData>([]);
}

const VIEWPORT_MARGIN = 16;
const PANEL_GAP = 6;
const MIN_PANEL_WIDTH = 128;
const DASH_WIDTHS = [28, 20, 14, 9];
const OPEN_DELAY = 120;
const SWITCH_DELAY = 260;
const CLOSE_DELAY = 300;

type PointerPoint = { clientX: number; clientY: number };
type PanelAim = {
  depth: number;
  origin: PointerPoint;
  edge: DOMRect;
  leftmostX: number;
  onMove?: (inside: boolean) => void;
};

function inPanelTriangle({ origin, edge }: PanelAim, { clientX, clientY }: PointerPoint) {
  // Panels open to the left. Interpolate the two sides from the last point
  // on the trigger to the panel's right corners.
  const progress = (origin.clientX - clientX) / (origin.clientX - edge.right);
  if (progress < 0 || progress > 1) return false;
  const top = origin.clientY + progress * (edge.top - origin.clientY);
  const bottom = origin.clientY + progress * (edge.bottom - origin.clientY);
  return clientY >= top && clientY <= bottom;
}

function sameHeadings(previous: TableOfContentData, next: TableOfContentData) {
  return previous.length === next.length && previous.every((item, index) => {
    const other = next[index];
    return item.id === other.id && item.pos === other.pos && item.node === other.node && item.dom === other.dom;
  });
}

function useReadingHeading(editor: Editor | null, items: TableOfContentData) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const lastId = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !items.length) {
      lastId.current = null;
      setActiveId(null);
      return;
    }
    const view = editor.view.dom;
    const container = editorHost.scrollContainer(view);
    const scrollTarget = container ?? window;
    let headingMargin: number | undefined;
    let frame: number | null = null;
    const update = () => {
      frame = null;
      const scrollTop = container?.scrollTop ?? window.scrollY;
      const maxScroll = container
        ? container.scrollHeight - container.clientHeight
        : document.documentElement.scrollHeight - window.innerHeight;
      let index = 0;
      if (scrollTop > 0 && maxScroll - scrollTop <= 1) {
        index = items.length - 1;
      } else if (scrollTop > 0) {
        // Compare both edges in viewport coordinates, including the margin
        // applied when a heading is reached by a TOC jump.
        headingMargin ??= Number.parseFloat(getComputedStyle(items[0].dom).scrollMarginTop) || 0;
        const readingLine = (container?.getBoundingClientRect().top ?? 0) +
          (container?.clientTop ?? 0) + headingMargin + 1;
        let low = 0;
        let high = items.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (items[middle].dom.getBoundingClientRect().top <= readingLine) low = middle + 1;
          else high = middle;
        }
        index = Math.max(0, low - 1);
      }
      // The first heading is already current on mount. Keep it implicit so
      // the first measurement doesn't rerender the entire rail at the top.
      const id = index === 0 ? null : items[index].id;
      if (id !== lastId.current) {
        lastId.current = id;
        setActiveId(id);
      }
    };
    const schedule = () => { if (frame === null) frame = requestAnimationFrame(update); };
    schedule();
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(view);
    if (container) observer.observe(container);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      scrollTarget.removeEventListener("scroll", schedule);
    };
  }, [editor, items]);
  return activeId ?? items[0]?.id;
}

// Headings keep inline math as raw LaTeX, so render it like the editor does.
export function headingTitleHtml(node: PMNode) {
  const parts: string[] = [];
  node.forEach((child) => {
    if (child.type.name === "inlineMath") {
      const source = child.textContent.replace(/\u200b/g, "");
      try {
        parts.push(renderLatex(source));
      } catch {
        // KaTeX still throws on some input, e.g. very deep nesting.
        parts.push(escapeText(source));
      }
    } else if (child.isText) {
      parts.push(escapeText(child.text ?? ""));
    }
  });
  return parts.join("");
}
function escapeText(text: string) {
  const span = document.createElement("span");
  span.textContent = text;
  return span.innerHTML;
}
export function HeadingTitle({ node }: { node: PMNode }) {
  const html = useMemo(() => headingTitleHtml(node), [node]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function outlineText(text: string) {
  return text.replace(/\u200b/g, "").trim();
}

function showTruncatedTitle({ currentTarget }: PointerEvent<HTMLSpanElement>) {
  currentTarget.title = currentTarget.scrollWidth > currentTarget.clientWidth
    ? currentTarget.parentElement?.getAttribute("aria-label") ?? ""
    : "";
}

function DesktopTableOfContents({
  moduleId,
  editor,
  store,
  numbered = false,
  sectionFocus = true,
}: {
  editor: Editor | null;
  store: TocStore;
  moduleId: string;
  numbered?: boolean;
  sectionFocus?: boolean;
}) {
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const showBlocks = useSelector(appStore, (state) => moduleNavigationPreference(state, moduleId, "foldableBlocksInOutline"));
  const doc = useEditorState({
    editor,
    selector: ({ editor }) => numbered || showBlocks || anchorId !== null ? editor?.state.doc : null,
    equalityFn: Object.is,
  });
  const numberMap = useMemo(() => numbered && doc ? headingNumbers(doc) : new Map<number, string>(), [doc, numbered]);
  const numberAt = (pos: number) => numberMap.has(pos) ? `${numberMap.get(pos)}\u00a0` : "";
  const sectionLabel = (item: TableOfContentDataItem) => numberAt(item.pos) + (outlineText(item.textContent) || UNTITLED_SECTION);
  // Editing the body can leave the heading nodes and their positions unchanged.
  const allItems = useSelector(store, (state) => state, { compare: sameHeadings });
  // Focus changes don't touch the document, so the TOC extension won't report them.
  const focusRange = useEditorState({
    editor,
    selector: ({ editor }) => {
      const range = editor ? getFocusedSectionRange(editor.state) : null;
      return range ? `${range.from}:${range.to}` : null;
    },
  });
  // Folding doesn't touch the document either. Serialised so equal folds compare equal.
  const foldedRanges = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor ? JSON.stringify(getFoldedRanges(editor.state)) : "[]",
  });
  const folded = useMemo(
    () =>
      JSON.parse(foldedRanges ?? "[]") as ReturnType<typeof getFoldedRanges>,
    [foldedRanges],
  );
  const foldableHeadings = useMemo(() => {
    const ids = new Set<string>();
    if (!doc) return ids;
    for (const { id, pos, end } of outline(doc)) {
      const node = doc.nodeAt(pos);
      if (id && node && end > pos + node.nodeSize) ids.add(id);
    }
    return ids;
  }, [doc]);
  // Headings inside a folded section are hidden in the editor, so leave them out
  // here too; their folded heading is marked instead.
  const items = useMemo(() => {
    const [from, to] = focusRange?.split(":").map(Number) ?? [];
    // Both the outline and folded ranges are in document order. Sweep once,
    // rather than searching every fold for every heading.
    let rangeIndex = 0;
    return allItems.filter(item => {
      while (rangeIndex < folded.length && folded[rangeIndex].to <= item.pos) rangeIndex++;
      const range = folded[rangeIndex];
      return (!focusRange || (item.pos >= from && item.pos < to))
        && !(range && item.pos >= range.from && item.pos < range.to);
    });
  }, [allItems, focusRange, folded]);
  const blocksByHeading = useMemo(() => {
    const blocks = new Map<number, ReturnType<typeof outlineBlocks>>();
    if (!showBlocks || !doc) return blocks;
    const visiblePositions = new Set(items.map(item => item.pos));
    for (const block of outlineBlocks(doc)) {
      if (block.headingPos === null || !visiblePositions.has(block.headingPos) ||
        folded.some(range => block.pos >= range.from && block.pos < range.to)) continue;
      const siblings = blocks.get(block.headingPos) ?? [];
      siblings.push(block);
      blocks.set(block.headingPos, siblings);
    }
    return blocks;
  }, [showBlocks, doc, items, folded]);
  const { children, parents, byId, minLevel } = useMemo(() => {
    const children = new Map<string | null, TableOfContentData>();
    const parents = new Map<string, string>();
    const byId = new Map<string, TableOfContentDataItem>();
    const path: TableOfContentData = [];
    for (const item of items) {
      while (path.length && path[path.length - 1].originalLevel >= item.originalLevel) path.pop();
      const parent = path[path.length - 1]?.id ?? null;
      const siblings = children.get(parent) ?? [];
      siblings.push(item);
      children.set(parent, siblings);
      if (parent !== null) parents.set(item.id, parent);
      byId.set(item.id, item);
      path.push(item);
    }
    const minLevel = items.reduce((min, item) => Math.min(min, item.originalLevel), Infinity);
    return { children, parents, byId, minLevel };
  }, [items]);
  const focusedPos = focusRange ? Number(focusRange.split(":")[0]) : null;
  const scope = items[0]?.pos === focusedPos ? items[0] : null;
  const rootItems = children.get(scope?.id ?? null) ?? [];
  const railItems = rootItems.flatMap(item => {
    if (item.originalLevel !== 1) return [item];
    const subheadings = children.get(item.id)?.filter(child => child.originalLevel === 2) ?? [];
    return [item, ...subheadings];
  });
  if (scope) railItems.unshift(scope);
  const activeId = useReadingHeading(editor, items);
  const readingPath = useMemo(() => {
    const path = new Set<string>();
    for (let id: string | undefined = activeId; id; id = parents.get(id)) path.add(id);
    return path;
  }, [activeId, parents]);

  const [openPath, setOpenPath] = useState<string[]>([]);
  const [pinned, setPinned] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerPoint = useRef<(PointerPoint & { trigger: HTMLElement }) | null>(null);
  const pointerAim = useRef<PanelAim | null>(null);
  const focusRequest = useRef<number | null>(null);
  const pressType = useRef("");
  const suppressFocus = useRef(false);
  const revealedRows = useRef(new WeakMap<HTMLElement, HTMLElement>());
  const popupId = useId();
  const panelId = (depth: number) => `${popupId}-${depth}`;
  const foldedHeadings = useMemo(() => new Set(folded.map(range => range.heading)), [folded]);
  const anchor = anchorId ? byId.get(anchorId) : null;
  const relatedIds = new Set(anchor ? [anchor.id, ...(children.get(anchor.id) ?? []).map(child => child.id)] : []);
  const panelParents: TableOfContentDataItem[] = anchor ? [anchor] : [];
  for (const id of openPath) {
    const item = byId.get(id);
    const parentId = parents.get(id);
    const panelParent = panelParents[panelParents.length - 1];
    // The rail panel starts with the hovered section itself. Flyouts keep
    // their two tiers of descendants, so their branches start one level deeper.
    const branchParentId = panelParents.length === 1 ? parentId : parentId && parents.get(parentId);
    if (!item || !panelParent || branchParentId !== panelParent.id ||
      !children.has(id)) break;
    panelParents.push(item);
  }

  function cancelHover() {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    if (pointerAim.current) pointerAim.current.onMove = undefined;
  }
  function clearAim() {
    cancelHover();
    pointerAim.current = null;
  }
  function rememberTrigger({ pointerType, currentTarget, clientX, clientY }: PointerEvent<HTMLElement>) {
    if (pointerType !== "touch") triggerPoint.current = { trigger: currentTarget, clientX, clientY };
  }
  function leaveTrigger(event: PointerEvent<HTMLElement>, panelDepth?: number) {
    cancelHover();
    const origin = triggerPoint.current;
    if (event.pointerType === "touch" || panelDepth === undefined || origin?.trigger !== event.currentTarget) return;
    const panel = findPanel(panelDepth);
    if (!panel || panel.style.visibility === "hidden") return;
    const edge = panel.getBoundingClientRect();
    if (edge.right >= origin.clientX) return;
    pointerAim.current = { depth: panelDepth, origin, edge, leftmostX: origin.clientX };
  }
  function schedulePointerAction(event: PointerEvent<HTMLElement>, action: () => void, delay: number, depth?: number) {
    cancelHover();
    const schedule = (wait: number) => {
      if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
      if (wait === 0) action();
      else hoverTimer.current = setTimeout(action, wait);
    };
    const aim = pointerAim.current;
    if (aim && (depth === undefined || aim.depth === depth) && inPanelTriangle(aim, event)) {
      const aimDelay = depth === undefined ? CLOSE_DELAY : SWITCH_DELAY;
      aim.leftmostX = Math.min(aim.leftmostX, event.clientX);
      aim.onMove = inside => {
        if (inside || delay !== aimDelay) schedule(inside ? aimDelay : delay);
      };
      schedule(aimDelay);
    } else {
      pointerAim.current = null;
      schedule(delay);
    }
  }
  function closeOutline() {
    clearAim();
    triggerPoint.current = null;
    focusRequest.current = null;
    setAnchorId(null);
    setOpenPath(path => path.length ? [] : path);
    setPinned(false);
  }
  function openOutline(id: string) {
    clearAim();
    if (anchorId !== id) setOpenPath([]);
    setAnchorId(id);
  }
  function selectBranch(depth: number, id: string | null) {
    clearAim();
    setOpenPath(path => {
      if (path[depth] === id || (id === null && depth >= path.length)) return path;
      const next = path.slice(0, depth);
      if (id !== null) next.push(id);
      return next;
    });
  }
  function hoverRow(event: PointerEvent<HTMLElement>, depth: number, id: string | null) {
    if (event.pointerType === "touch") return;
    const branch = panelParents[depth + 1];
    if ((branch?.id ?? null) === id) {
      clearAim();
      return;
    }
    schedulePointerAction(event, () => selectBranch(depth, id), branch ? SWITCH_DELAY : OPEN_DELAY, depth + 1);
  }
  function findDash(id: string) {
    return navRef.current?.querySelector<HTMLButtonElement>(`.toc-dash[data-heading-id="${CSS.escape(id)}"]`);
  }
  function findRow(id: string) {
    return navRef.current?.querySelector<HTMLElement>(`.toc-row[data-heading-id="${CSS.escape(id)}"]`);
  }
  function findPanel(depth: number) {
    return document.getElementById(panelId(depth));
  }
  function returnToDash() {
    if (!navRef.current?.contains(document.activeElement)) return;
    suppressFocus.current = true;
    const dash = (anchorId ? findDash(anchorId) : null) ?? navRef.current.querySelector<HTMLButtonElement>(".toc-dash");
    dash?.focus({ preventScroll: true });
    suppressFocus.current = false;
  }

  useEffect(() => () => { clearAim(); }, []);
  useEffect(() => { closeOutline(); }, [editor, focusRange]);
  useLayoutEffect(() => {
    // Keep the popup open when folding its section, and discard branches
    // whose rows disappeared so unfolding does not reopen stale flyouts.
    if (anchorId && !anchor) closeOutline();
    else if (anchor && openPath.length >= panelParents.length) selectBranch(panelParents.length - 1, null);
  }, [anchorId, anchor, openPath.length, panelParents.length]);
  const hasOutline = anchorId !== null;
  useEffect(() => {
    if (!hasOutline) return;
    const trackAim = (event: globalThis.PointerEvent) => {
      const aim = pointerAim.current;
      if (!aim || event.pointerType === "touch") return;
      if (!inPanelTriangle(aim, event)) {
        pointerAim.current = null;
        aim.onMove?.(false);
      } else if (event.clientX < aim.leftmostX) {
        // Keep the intent delay running from the last progress toward the
        // panel, including when the pointer crosses the gap outside the nav.
        aim.leftmostX = event.clientX;
        aim.onMove?.(true);
      }
    };
    document.addEventListener("pointermove", trackAim);
    return () => document.removeEventListener("pointermove", trackAim);
  }, [hasOutline]);
  useEffect(() => {
    if (!pinned) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !navRef.current?.contains(event.target)) closeOutline();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [pinned]);

  useLayoutEffect(() => {
    const panel = navRef.current?.querySelector<HTMLElement>(".toc-popup");
    if (panel) panel.scrollTop = 0;
  }, [anchorId]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!anchorId || !nav) return;
    const panels = [...nav.querySelectorAll<HTMLDivElement>(".toc-popup")];
    const position = () => {
      const bounds = nav.getBoundingClientRect();
      const dash = findDash(anchorId)?.getBoundingClientRect() ?? bounds;
      const contentTop = (editor && !editor.isDestroyed
        ? editorHost.scrollContainer(editor.view.dom)?.getBoundingClientRect().top : null) ?? 0;
      const minTop = Math.max(VIEWPORT_MARGIN, contentTop + VIEWPORT_MARGIN);
      const maxHeight = Math.max(0, window.innerHeight - minTop - VIEWPORT_MARGIN);
      let right = bounds.left - PANEL_GAP;
      let visible = true;
      for (const [depth, panel] of panels.entries()) {
        const parent = panels[depth - 1]?.getBoundingClientRect();
        const row = depth > 0 ? findRow(openPath[depth - 1])?.getBoundingClientRect() : null;
        if (parent && row) visible &&= row.bottom > parent.top && row.top < parent.bottom;
        panel.style.visibility = visible ? "visible" : "hidden";
        panel.style.maxHeight = `${maxHeight}px`;
        panel.style.setProperty("--toc-panel-width", `${Math.min(
          window.innerWidth - 2 * VIEWPORT_MARGIN,
          Math.max(MIN_PANEL_WIDTH, right - VIEWPORT_MARGIN),
        )}px`);
        const left = Math.max(VIEWPORT_MARGIN, right - panel.offsetWidth);
        const top = row ? row.top - 4 : dash.top + (dash.height - panel.offsetHeight) / 2;
        panel.style.left = `${left - bounds.left}px`;
        panel.style.top = `${Math.max(minTop, Math.min(top, minTop + maxHeight - panel.offsetHeight)) - bounds.top}px`;
        right = left - PANEL_GAP;
      }
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(nav);
    panels.forEach(panel => observer.observe(panel));
    nav.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      nav.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [anchorId, openPath, items, blocksByHeading, editor]);

  useLayoutEffect(() => {
    for (const panel of navRef.current?.querySelectorAll<HTMLElement>(".toc-popup") ?? []) {
      const activeRows = panel.querySelectorAll<HTMLElement>('.toc-row[data-reading="true"]');
      const active = activeRows[activeRows.length - 1];
      if (!active || revealedRows.current.get(panel) === active) continue;
      revealedRows.current.set(panel, active);
      const bounds = panel.getBoundingClientRect();
      const row = active.getBoundingClientRect();
      if (row.top < bounds.top) panel.scrollTop -= bounds.top - row.top;
      else if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom;
    }
    if (focusRequest.current !== null) {
      findPanel(focusRequest.current)?.querySelector<HTMLButtonElement>(".toc-item")?.focus();
      focusRequest.current = null;
    }
  }, [anchorId, openPath, readingPath]);

  function jumpTo(item: TableOfContentDataItem) {
    const heading = editor?.view.dom.querySelector<HTMLElement>(`[${TOC_ID_ATTRIBUTE}="${CSS.escape(item.id)}"]`) ?? item.dom;
    heading.scrollIntoView({ behavior: "smooth", block: "start" });
    returnToDash();
    closeOutline();
  }
  function toggleFocus(item: TableOfContentDataItem) {
    if (!editor) return;
    const heading = editor.view.nodeDOM(item.pos);
    if (!(heading instanceof HTMLElement)) return;
    if (focusedPos === item.pos) {
      showWholeNote(editor, heading);
    } else {
      const container = editorHost.scrollContainer(editor.view.dom);
      if (container) beginHostNavigation(container);
      editor.chain().setTextSelection(item.pos + 1).showSection(item.pos).run();
      heading.scrollIntoView({ behavior: "instant", block: "start" });
    }
    returnToDash();
    closeOutline();
  }
  function openWithKeyboard(depth: number, item: TableOfContentDataItem) {
    if (openPath[depth] === item.id) {
      findPanel(depth + 1)?.querySelector<HTMLButtonElement>(".toc-item")?.focus();
    } else {
      focusRequest.current = depth + 1;
      selectBranch(depth, item.id);
    }
  }
  function onPanelKeyDown(event: KeyboardEvent<HTMLDivElement>, depth: number) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      if (depth === 0) {
        returnToDash();
      } else {
        findRow(openPath[depth - 1])?.querySelector<HTMLButtonElement>(".toc-item")?.focus();
        selectBranch(depth - 1, null);
      }
      return;
    }
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".toc-item")];
    const current = document.activeElement?.closest(".toc-row")?.querySelector<HTMLButtonElement>(".toc-item");
    const index = buttons.indexOf(current ?? document.activeElement as HTMLButtonElement);
    const target = event.key === "ArrowDown" ? Math.min(index + 1, buttons.length - 1)
      : event.key === "ArrowUp" ? Math.max(index - 1, 0)
      : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
    if (target !== null) { event.preventDefault(); buttons[target]?.focus(); }
  }
  function renderRow(item: TableOfContentDataItem, depth: number, nested = false) {
    const focused = focusedPos === item.pos;
    const focusLabel = `${focused ? "Unfocus" : "Focus on"} ${sectionLabel(item)}`;
    const isFolded = foldedHeadings.has(item.pos);
    const title = sectionLabel(item);
    const canOpen = nested && children.has(item.id);
    const expanded = canOpen && panelParents[depth + 1]?.id === item.id;
    const rowClass = nested ? "toc-row toc-child" : focused ? "toc-row toc-scope" : "toc-row";
    return <div className={rowClass}
      data-heading-id={item.id} data-active={item.id === activeId} data-reading={readingPath.has(item.id)} data-expanded={expanded}
      onPointerEnter={event => {
        if (canOpen) rememberTrigger(event);
        hoverRow(event, depth, canOpen ? item.id : null);
      }}
      onPointerMove={canOpen ? rememberTrigger : undefined}
      onPointerLeave={event => leaveTrigger(event, expanded ? depth + 1 : undefined)}
      onKeyDown={event => {
        if (event.key === "ArrowLeft" && canOpen) {
          event.preventDefault();
          openWithKeyboard(depth, item);
        }
      }}>
      {canOpen && <button type="button" className="toc-subsections-action"
        aria-label={`Subsections of ${title}`} aria-expanded={expanded}
        aria-controls={expanded ? panelId(depth + 1) : undefined}
        onMouseDown={event => event.preventDefault()}
        onClick={() => selectBranch(depth, expanded ? null : item.id)}>
        <ChevronLeft aria-hidden="true" />
      </button>}
      <button type="button" className="toc-item" aria-label={title}
        aria-current={item.id === activeId ? "location" : undefined}
        onMouseDown={event => event.preventDefault()} onClick={() => jumpTo(item)}>
        <span className="toc-item-title" onPointerEnter={showTruncatedTitle}>{numberAt(item.pos)}{outlineText(item.node.textContent) ? <HeadingTitle node={item.node} /> : UNTITLED_SECTION}</span>
      </button>
      <div className="toc-row-actions">
        {foldableHeadings.has(item.id) && <button type="button" className="toc-fold-action"
          aria-label={`${isFolded ? "Unfold" : "Fold"} ${title}`} aria-expanded={!isFolded}
          onMouseDown={event => event.preventDefault()}
          onClick={() => { clearAim(); editor?.commands.toggleFold(item.pos); }}>
          <ChevronDown aria-hidden="true" />
        </button>}
        {sectionFocus && <button type="button" className="toc-focus-action" aria-label={focusLabel}
          title={focused ? "Show whole note" : "Focus on this section"} aria-pressed={focused}
          onMouseDown={event => event.preventDefault()} onClick={() => toggleFocus(item)}>
          {focused ? <Maximize2 /> : <Scan />}
        </button>}
      </div>
    </div>;
  }

  function renderBlockRows(parent: TableOfContentDataItem, depth: number, nested = false) {
    return blocksByHeading.get(parent.pos)?.map(block => {
      const text = outlineText(block.title.textContent);
      const title = text || "Untitled block";
      return <button key={block.pos} type="button" className="toc-item toc-block"
        aria-label={title} data-nested={nested}
        onPointerEnter={event => hoverRow(event, depth, null)}
        onPointerLeave={cancelHover}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const element = editor?.view.nodeDOM(block.pos);
          if (element instanceof Element) element.scrollIntoView({ behavior: "smooth", block: "start" });
          returnToDash();
          closeOutline();
        }}>
        <ChevronRight aria-hidden="true" />
        <span className="toc-item-title" onPointerEnter={showTruncatedTitle}>{text ? <HeadingTitle node={block.title} /> : title}</span>
      </button>;
    });
  }

  // The rail shows only h1 and h2, so a deeper reading heading marks its
  // nearest visible ancestor as current.
  const railCurrentId = railItems.reduce<string | null>((current, item) => readingPath.has(item.id) ? item.id : current, null);

  if (!editor || !railItems.length) return null;
  return <nav ref={navRef} className="toc" aria-label="Table of contents"
    onKeyDown={event => {
      if (event.key === "Escape" && anchorId) {
        event.preventDefault();
        returnToDash();
        closeOutline();
      }
    }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) closeOutline(); }}
    onPointerEnter={cancelHover}
    onPointerLeave={event => {
      cancelHover();
      if (event.pointerType !== "touch" && !pinned && !navRef.current?.contains(document.activeElement)) {
        schedulePointerAction(event, closeOutline, CLOSE_DELAY);
      }
    }}>
    <div className="toc-rail" style={{ "--toc-rows": railItems.length } as CSSProperties}>
      {railItems.map((item, index) => <button key={item.id} type="button" className="toc-dash"
        data-heading-id={item.id} data-active={item.id === railCurrentId}
        data-ancestor={railCurrentId !== null && item.id !== railCurrentId && readingPath.has(item.id)}
        data-folded={foldedHeadings.has(item.pos)} data-related={relatedIds.has(item.id)}
        aria-label={sectionLabel(item)} aria-expanded={anchorId === item.id}
        aria-current={item.id === activeId ? "location" : undefined}
        aria-controls={anchorId === item.id ? panelId(0) : undefined}
        onPointerEnter={event => {
          if (event.pointerType === "touch" || pinned) return;
          rememberTrigger(event);
          if (anchorId === item.id) clearAim();
          else schedulePointerAction(event, () => openOutline(item.id), anchorId ? 0 : OPEN_DELAY, 0);
        }}
        onPointerMove={rememberTrigger}
        onPointerLeave={event => leaveTrigger(event, anchorId === item.id ? 0 : undefined)}
        onMouseDown={event => event.preventDefault()}
        onPointerDown={event => { pressType.current = event.pointerType; }}
        onFocus={event => {
          if (!suppressFocus.current && event.currentTarget.matches(":focus-visible")) openOutline(item.id);
        }}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
            event.preventDefault();
            const target = event.key === "Home" ? 0 : event.key === "End" ? railItems.length - 1
              : Math.max(0, Math.min(railItems.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
            findDash(railItems[target].id)?.focus();
          } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const first = anchorId === item.id ? findPanel(0)?.querySelector<HTMLButtonElement>(".toc-item") : null;
            if (first) first.focus();
            else focusRequest.current = 0;
            openOutline(item.id);
          }
        }}
        onClick={event => {
          const touch = event.detail > 0 && pressType.current === "touch";
          pressType.current = "";
          if (touch && (!pinned || anchorId !== item.id)) {
            openOutline(item.id);
            setPinned(true);
          } else jumpTo(item);
        }}>
        <span style={{ "--toc-dash-width": `${DASH_WIDTHS[Math.min(item.originalLevel - minLevel, DASH_WIDTHS.length - 1)]}px` } as CSSProperties} />
      </button>)}
    </div>
    {panelParents.map((parent, depth) =>
      <div key={depth === 0 ? popupId : parent.id} id={panelId(depth)}
        className={`toc-popup ${surfaceClass}`} role="region"
        aria-label={`Contents of ${sectionLabel(parent)}`}
        onPointerEnter={clearAim}
        onWheel={event => event.stopPropagation()}
        onKeyDown={event => onPanelKeyDown(event, depth)}>
        {(depth === 0 ? [parent] : children.get(parent.id) ?? []).map(item => <Fragment key={item.id}>
          {renderRow(item, depth)}
          {renderBlockRows(item, depth)}
          {children.get(item.id)?.map(child => <Fragment key={child.id}>
            {renderRow(child, depth, true)}
            {renderBlockRows(child, depth, true)}
          </Fragment>)}
        </Fragment>)}
      </div>)}
  </nav>;
}

export function TableOfContents(props: { moduleId: string; editor: Editor | null; store: TocStore; numbered?: boolean; sectionFocus?: boolean }) {
  const host = useEditorHost();
  return host.isNative ? null : <DesktopTableOfContents {...props} />;
}
