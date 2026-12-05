import { useEditorHost } from "@/lib/editor-host-context";
import { beginHostNavigation, editorHost } from "@/lib/editor-host";
import { TOC_ID_ATTRIBUTE, outlineBlocks } from "../lib/outline.ts";
import { pointInTriangle, type Point } from "@/lib/menu-aim";
import { headingNumbers } from "@/lib/heading-numbering";
import {
  type CSSProperties,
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
import { ChevronRight, Maximize2, Scan } from "lucide-react";
import { getFocusedSectionRange, showWholeNote } from "@/lib/section-focus";
import { getFoldedRanges } from "@/lib/heading-fold";
import { appStore, moduleNavigationPreference } from "@/lib/store";

export type TocStore = ReturnType<typeof createTocStore>;

export function createTocStore() {
  return createStore<TableOfContentData>([]);
}

// Dash width in the rail, by nesting level.
const DASH_WIDTHS = [28, 20, 14, 9];
// Keeps the popup this far from the window edges.
const VIEWPORT_MARGIN = 16;

function sameHeadings(previous: TableOfContentData, next: TableOfContentData) {
  return previous.length === next.length && previous.every((item, index) => {
    const other = next[index];
    return item.id === other.id && item.pos === other.pos && item.node === other.node && item.dom === other.dom;
  });
}

function useReadingHeading(editor: Editor | null, items: TableOfContentData) {
  const [activeId, setActiveId] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !items.length) {
      setActiveId(null);
      return;
    }
    const view = editor.view.dom;
    const container = editorHost.scrollContainer(view);
    const scrollTarget = container ?? window;
    const headingMargin = Number.parseFloat(getComputedStyle(items[0].dom).scrollMarginTop) || 0;
    let frame: number | null = null;
    let lastId: string | null = null;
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
      const id = items[index].id;
      if (id !== lastId) {
        lastId = id;
        setActiveId(id);
      }
    };
    const schedule = () => { if (frame === null) frame = requestAnimationFrame(update); };
    update();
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
  return activeId;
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

function DesktopTableOfContents({
  moduleId,
  editor,
  store,
  numbered = false,
}: {
  editor: Editor | null;
  store: TocStore;
  moduleId: string;
  numbered?: boolean;
}) {
  const showBlocks = useSelector(appStore, (state) => moduleNavigationPreference(state, moduleId, "foldableBlocksInOutline"));
  const doc = useEditorState({ editor, selector: ({ editor }) => numbered || showBlocks ? editor?.state.doc : null, equalityFn: Object.is });
  const numberMap = useMemo(() => numbered && doc ? headingNumbers(doc) : new Map<number, string>(), [doc, numbered]);
  const numberAt = (pos: number) => numbered ? `${numberMap.get(pos) ?? ""} ` : "";
  // TipTap republishes the same headings with different scroll flags. The
  // rail measures its own scroll pane and only needs structural updates here.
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
  const blocks = useMemo(() => {
    if (!showBlocks || !doc) return [];
    const [from, to] = focusRange?.split(":").map(Number) ?? [];
    return outlineBlocks(doc).filter(block =>
      (!focusRange || (block.pos >= from && block.pos < to)) &&
      !folded.some(range => block.pos >= range.from && block.pos < range.to));
  }, [showBlocks, doc, focusRange, folded]);
  const minLevel = items.reduce((min, item) => Math.min(min, item.originalLevel), Infinity);
  const activeId = useReadingHeading(editor, items);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const { railItems, readingPath } = useMemo(() => {
    const parents = new Map<string, string>();
    const path: TableOfContentData = [];
    for (const item of items) {
      while (path.length && path[path.length - 1].originalLevel >= item.originalLevel) path.pop();
      if (path.length) parents.set(item.id, path[path.length - 1].id);
      path.push(item);
    }
    const readingPath = new Set<string>();
    for (let id: string | undefined = activeId ?? items[0]?.id; id; id = parents.get(id)) readingPath.add(id);
    const railItems = items.filter(item => {
      const parent = parents.get(item.id);
      // Keep the popup anchor mounted while the reader scrolls with it open.
      return !parent || readingPath.has(parent) || item.id === hoveredId;
    });
    return { railItems, readingPath };
  }, [items, activeId, hoveredId]);
  const hoveredIndex = items.findIndex(item => item.id === hoveredId);
  const hovered = items[hoveredIndex];
  const descendants: TableOfContentData = [];
  if (hovered) {
    for (const item of items.slice(hoveredIndex + 1)) {
      if (item.originalLevel <= hovered.originalLevel) break;
      descendants.push(item);
    }
  }
  const relatedIds = new Set([hovered?.id, ...descendants.map(item => item.id)]);
  const [pinned, setPinned] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useLayoutEffect(() => {
    if (focusRequest && popupRef.current) {
      popupRef.current.querySelector<HTMLButtonElement>(".toc-item")?.focus();
    }
  }, [focusRequest]);
  const popupRef = useRef<HTMLDivElement>(null);
  const dashRefs = useRef(new Map<string, HTMLButtonElement>());
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef<Point | null>(null);
  const aimOrigin = useRef<Point | null>(null);
  const pendingAim = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const pressType = useRef("");
  const suppressFocus = useRef(false);
  const popupId = useId();
  const foldedHeadings = useMemo(() => new Set(folded.map(range => range.heading)), [folded]);
  const isFolded = (item: TableOfContentDataItem) => foldedHeadings.has(item.pos);

  function cancelClose() {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }
  function cancelAim() {
    if (pendingAim.current) clearTimeout(pendingAim.current.timer);
    pendingAim.current = null;
    aimOrigin.current = null;
  }
  function closePopup() {
    cancelAim();
    pointer.current = null;
    cancelClose();
    setHoveredId(null);
    setPinned(false);
  }
  function openPopup(id: string) {
    cancelAim();
    cancelClose();
    setHoveredId(id);
  }
  function trackPointer(event: React.PointerEvent<HTMLElement>) {
    if (event.pointerType === "touch" || pinned) return;
    const point = { x: event.clientX, y: event.clientY };
    const previous = pointer.current;
    pointer.current = point;
    const dash = (event.target as Element).closest<HTMLButtonElement>(".toc-dash");
    const id = dash?.dataset.headingId;
    if (!id || id === hoveredId) { cancelAim(); return; }
    const bounds = popupRef.current?.getBoundingClientRect();
    const origin = aimOrigin.current ?? previous;
    // The popup sits to the left. Vertical scrubbing must never be delayed.
    if (bounds && origin && previous && point.x < previous.x && pointInTriangle(point, origin,
      { x: bounds.right, y: bounds.top }, { x: bounds.right, y: bounds.bottom })) {
      aimOrigin.current = origin;
      if (pendingAim.current) clearTimeout(pendingAim.current.timer);
      pendingAim.current = { id, timer: setTimeout(() => openPopup(id), 150) };
      return;
    }
    openPopup(id);
  }
  function returnToDash() {
    suppressFocus.current = true;
    if (hoveredId) dashRefs.current.get(hoveredId)?.focus({ preventScroll: true });
    suppressFocus.current = false;
  }
  useEffect(() => () => { cancelClose(); cancelAim(); }, []);
  useEffect(() => {
    closePopup();
  }, [editor, focusRange, foldedRanges]);
  useEffect(() => {
    if (!pinned) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !navRef.current?.contains(event.target)) closePopup();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [pinned]);

  useLayoutEffect(() => {
    const position = () => {
      const popup = popupRef.current;
      const nav = navRef.current;
      const dash = hoveredId ? dashRefs.current.get(hoveredId) : null;
      if (!popup || !nav || !dash) return;
      const bounds = nav.getBoundingClientRect();
      const anchor = dash.getBoundingClientRect();
      const contentTop = (editor ? editorHost.scrollContainer(editor.view.dom) : null)?.getBoundingClientRect().top ?? 0;
      const minTop = Math.max(VIEWPORT_MARGIN, contentTop + VIEWPORT_MARGIN);
      popup.style.maxHeight = `${Math.max(0, window.innerHeight - minTop - VIEWPORT_MARGIN)}px`;
      popup.style.top = `${Math.max(minTop, Math.min(anchor.top + anchor.height / 2 - popup.offsetHeight / 2,
        window.innerHeight - VIEWPORT_MARGIN - popup.offsetHeight)) - bounds.top}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    if (navRef.current) observer.observe(navRef.current);
    if (popupRef.current) observer.observe(popupRef.current);
    window.addEventListener("resize", position);
    return () => { observer.disconnect(); window.removeEventListener("resize", position); };
  }, [hoveredId, railItems, editor]);

  useLayoutEffect(() => {
    const popup = popupRef.current;
    const active = popup?.querySelector<HTMLElement>('[data-active="true"]');
    if (!popup || !active) return;
    const bounds = popup.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < bounds.top) popup.scrollTop -= bounds.top - row.top;
    else if (row.bottom > bounds.bottom) popup.scrollTop += row.bottom - bounds.bottom;
  }, [hoveredId, activeId]);

  function scrollTo(item: TableOfContentDataItem) {
    const heading = editor?.view.dom.querySelector<HTMLElement>(`[${TOC_ID_ATTRIBUTE}="${CSS.escape(item.id)}"]`) ?? item.dom;
    heading.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function toggleFocus(item: TableOfContentDataItem) {
    if (!editor) return;
    const heading = editor.view.nodeDOM(item.pos);
    if (!(heading instanceof HTMLElement)) return;
    const returnFocus = popupRef.current?.contains(document.activeElement);
    if (getFocusedSectionRange(editor.state)?.from === item.pos) {
      showWholeNote(editor, heading);
    } else {
      const container = editorHost.scrollContainer(editor.view.dom);
      if (container) beginHostNavigation(container);
      editor.chain().setTextSelection(item.pos + 1).showSection(item.pos).run();
      heading.scrollIntoView({ behavior: "instant", block: "start" });
    }
    if (returnFocus) returnToDash();
    closePopup();
  }
  function renderRow(item: TableOfContentDataItem) {
    const focused = focusRange?.split(":")[0] === String(item.pos);
    const focusLabel = `${focused ? "Unfocus" : "Focus on"} ${item.textContent}`;
    return <div key={item.id} className="toc-row" data-active={item.id === activeId}>
      <button type="button" className="toc-item"
        aria-label={numberAt(item.pos) + item.textContent} aria-current={item.id === activeId ? "location" : undefined}
        style={{ paddingLeft: `${0.625 + Math.max(0, item.originalLevel - hovered!.originalLevel) * 0.625}rem` }}
        onMouseDown={event => event.preventDefault()}
        onClick={() => { scrollTo(item); closePopup(); }}>
        <span className="toc-item-title">{numberAt(item.pos)}<HeadingTitle node={item.node} /></span>
        {isFolded(item) && <ChevronRight aria-label="Folded" />}
      </button>
      <div className="toc-row-actions">
        <button type="button" className="toc-focus-action" aria-label={focusLabel}
          title={focused ? "Show whole note" : "Focus on this section"} aria-pressed={focused}
          onMouseDown={event => event.preventDefault()} onClick={() => toggleFocus(item)}>
          {focused ? <Maximize2 /> : <Scan />}
        </button>
      </div>
    </div>;
  }

  // A block belongs to the heading above it, up to the next heading.
  function renderBlockRows(item: TableOfContentDataItem) {
    const level = Math.max(0, item.originalLevel - hovered!.originalLevel) + 1;
    return blocks.filter((block) => block.headingPos === item.pos).map((block) =>
      <button key={`block:${block.pos}`} type="button" className="toc-item toc-block"
        aria-label={block.title.textContent || "Untitled block"}
        style={{ paddingLeft: `${0.5 + level * 0.625}rem` }}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const element = editor?.view.nodeDOM(block.pos);
          if (element instanceof Element) element.scrollIntoView({ behavior: "smooth", block: "start" });
          closePopup();
        }}>
        <span className="toc-item-title"><ChevronRight className="toc-block-icon" aria-hidden="true" />
          {block.title.childCount ? <HeadingTitle node={block.title} /> : "Untitled block"}</span>
      </button>);
  }

  if (!editor || !items.length) return null;
  return <nav ref={navRef} className="toc" aria-label="Table of contents"
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault(); returnToDash(); closePopup();
      }
    }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) closePopup(); }}
    onPointerEnter={cancelClose}
    onPointerMove={trackPointer}
    onPointerLeave={event => {
      cancelAim();
      if (event.pointerType !== "touch" && !pinned && !navRef.current?.contains(document.activeElement)) {
        cancelClose(); closeTimer.current = setTimeout(closePopup, 300);
      }
    }}>
    {hovered && <div ref={popupRef} id={popupId} className="toc-popup" role="region"
      aria-label={`Contents of ${numberAt(hovered.pos) + hovered.textContent}`}
      onWheel={event => event.stopPropagation()}
      onKeyDown={event => {
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".toc-item")];
        const current = document.activeElement?.closest(".toc-row")?.querySelector<HTMLButtonElement>(".toc-item");
        const index = buttons.indexOf(current ?? document.activeElement as HTMLButtonElement);
        const target = event.key === "ArrowDown" ? Math.min(index + 1, buttons.length - 1)
          : event.key === "ArrowUp" ? Math.max(index - 1, 0)
          : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
        if (target !== null) { event.preventDefault(); buttons[target]?.focus(); }
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault(); returnToDash();
        }
      }}>
      {[hovered, ...descendants].map(item => <Fragment key={item.id}>
        {renderRow(item)}
        {renderBlockRows(item)}
      </Fragment>)}
    </div>}
    <div className="toc-rail" style={{ "--toc-rows": railItems.length } as CSSProperties}>
      {railItems.map((item, index) => <button key={item.id} type="button" className="toc-dash"
        ref={node => { if (node) dashRefs.current.set(item.id, node); else dashRefs.current.delete(item.id); }}
        data-heading-id={item.id} data-active={item.id === activeId}
        data-ancestor={activeId !== null && item.id !== activeId && readingPath.has(item.id)}
        data-folded={isFolded(item)} data-related={relatedIds.has(item.id)}
        aria-label={numberAt(item.pos) + item.textContent} aria-expanded={hoveredId === item.id}
        aria-current={item.id === activeId ? "location" : undefined}
        aria-controls={hoveredId === item.id ? popupId : undefined}
        onMouseDown={event => event.preventDefault()}
        onPointerDown={event => { pressType.current = event.pointerType; }}
        onFocus={event => { if (!suppressFocus.current && event.currentTarget.matches(":focus-visible")) openPopup(item.id); }}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
            event.preventDefault();
            const target = event.key === "Home" ? 0 : event.key === "End" ? railItems.length - 1
              : Math.max(0, Math.min(railItems.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
            dashRefs.current.get(railItems[target].id)?.focus();
          } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault(); setFocusRequest(request => request + 1); openPopup(item.id);
          }
        }}
        onClick={() => {
          const touch = pressType.current === "touch";
          pressType.current = "";
          if (touch && (!pinned || hoveredId !== item.id)) { openPopup(item.id); setPinned(true); return; }
          scrollTo(item); closePopup();
        }}>
        <span style={{ "--toc-dash-width": `${DASH_WIDTHS[Math.min(item.originalLevel - minLevel, DASH_WIDTHS.length - 1)]}px` } as CSSProperties} />
      </button>)}
    </div>
  </nav>;
}

export function TableOfContents(props: { moduleId: string; editor: Editor | null; store: TocStore; numbered?: boolean }) {
  const host = useEditorHost();
  return host.isNative ? null : <DesktopTableOfContents {...props} />;
}
