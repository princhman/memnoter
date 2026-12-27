import { type CSSProperties, type ReactNode, Fragment, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { UNTITLED_SECTION } from "@/lib/outline";
import { surfaceClass } from "./ui/surface";
import { pointInTriangle, type Point } from "@/lib/menu-aim";

export type TocHeading = { id: string; pos: number; originalLevel: number; textContent: string; isScrolledOver: boolean };
const DASH_WIDTHS = [28, 20, 14, 9];
const VIEWPORT_MARGIN = 16;

export function TableOfContentsView<T extends TocHeading>({ items, selectionRootId, resetKey, scrollContainer, label, title, onNavigate, isFolded = () => false, focusAction, blockRows }: {
  items: T[];
  selectionRootId: string | null;
  resetKey: string;
  scrollContainer: () => HTMLElement | null;
  label: (item: T) => string;
  title: (item: T) => ReactNode;
  onNavigate: (item: T) => void;
  isFolded?: (item: T) => boolean;
  focusAction?: (item: T) => { label: string; title: string; pressed: boolean; icon: ReactNode; run: () => void };
  blockRows?: (item: T, hovered: T, close: () => void) => ReactNode;
}) {
  const sectionLabel = (item: T) => label(item).trim() || UNTITLED_SECTION;
  const shallowLevels = useMemo(() => [...new Set(items.map(item => item.originalLevel))].sort((a, b) => a - b).slice(0, 2), [items]);
  const minLevel = shallowLevels[0];
  const roots = useMemo(() => items.filter(item => item.originalLevel === minLevel), [items, minLevel]);
  const sectionAt = (pos: number) => {
    let low = 0, high = roots.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (roots[middle].pos <= pos) low = middle + 1;
      else high = middle;
    }
    return roots[low - 1];
  };
  let activeItem = items[0];
  for (const item of items) if (item.isScrolledOver) activeItem = item;
  const activeId = activeItem?.id;
  const currentRoot = roots.find(item => item.id === selectionRootId) ?? sectionAt(activeItem?.pos ?? -1);
  const nextRoot = roots[roots.findIndex(item => item.id === currentRoot?.id) + 1];
  const railItems = items.filter(item => shallowLevels.includes(item.originalLevel)
    || (currentRoot && item.pos >= currentRoot.pos && (!nextRoot || item.pos < nextRoot.pos)));
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hovered = railItems.find(item => item.id === hoveredId);
  const hoveredIndex = items.findIndex(item => item.id === hoveredId);
  const descendants: T[] = [];
  if (hovered) {
    for (const item of items.slice(hoveredIndex + 1)) {
      if (item.originalLevel <= hovered.originalLevel) break;
      descendants.push(item);
    }
  }
  const relatedIds = new Set([hovered?.id, ...descendants.map(item => item.id)]);
  const [pinned, setPinned] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const focusRequest = useRef(false);
  const popupRef = useRef<HTMLDivElement>(null);
  const dashRefs = useRef(new Map<string, HTMLButtonElement>());
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef<Point | null>(null);
  const aimOrigin = useRef<Point | null>(null);
  const pendingAim = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const pressType = useRef("");
  const suppressFocus = useRef(false);
  const popupId = useId();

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
  }, [resetKey]);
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
      const content = scrollContainer()?.getBoundingClientRect();
      const contentTop = content?.top ?? 0;
      const contentBottom = Math.min(window.innerHeight, content?.bottom ?? window.innerHeight);
      const minTop = Math.max(VIEWPORT_MARGIN, contentTop + VIEWPORT_MARGIN);
      popup.style.maxHeight = `${Math.max(0, contentBottom - minTop - VIEWPORT_MARGIN)}px`;
      popup.style.top = `${Math.max(minTop, Math.min(anchor.top + anchor.height / 2 - popup.offsetHeight / 2,
        contentBottom - VIEWPORT_MARGIN - popup.offsetHeight)) - bounds.top}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    if (navRef.current) observer.observe(navRef.current);
    if (popupRef.current) observer.observe(popupRef.current);
    const pane = scrollContainer();
    if (pane) observer.observe(pane);
    window.addEventListener("resize", position);
    return () => { observer.disconnect(); window.removeEventListener("resize", position); };
  }, [hoveredId, items, selectionRootId, scrollContainer]);

  useLayoutEffect(() => {
    if (popupRef.current) popupRef.current.scrollTop = 0;
  }, [hoveredId]);

  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (popup && focusRequest.current) {
      focusRequest.current = false;
      popup.querySelector<HTMLButtonElement>(".toc-item")?.focus();
      return;
    }
    if (popup?.contains(document.activeElement)) return;
    const active = popup?.querySelector<HTMLElement>('[data-active="true"]');
    if (!popup || !active) return;
    const bounds = popup.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < bounds.top) popup.scrollTop -= bounds.top - row.top;
    else if (row.bottom > bounds.bottom) popup.scrollTop += row.bottom - bounds.bottom;
  }, [hoveredId, activeId]);

  function renderRow(item: T) {
    const action = focusAction?.(item);
    return <div key={item.id} className="toc-row" data-active={item.id === activeId}>
      <button type="button" className="toc-item"
        aria-label={sectionLabel(item)} aria-current={item.id === activeId ? "location" : undefined}
        style={{ paddingLeft: `${0.625 + Math.max(0, item.originalLevel - hovered!.originalLevel) * 0.625}rem` }}
        onMouseDown={event => event.preventDefault()}
        onClick={() => { onNavigate(item); closePopup(); }}>
        <span className="toc-item-title" onPointerEnter={({ currentTarget }) => {
          currentTarget.title = currentTarget.scrollWidth > currentTarget.clientWidth ? sectionLabel(item) : "";
        }}>{item.textContent.trim() ? title(item) : UNTITLED_SECTION}</span>
        {isFolded(item) && <ChevronRight aria-label="Folded" />}
      </button>
      {action && <div className="toc-row-actions">
        <button type="button" className="toc-focus-action" aria-label={action.label}
          title={action.title} aria-pressed={action.pressed}
          onMouseDown={event => event.preventDefault()} onClick={() => { const returnFocus = popupRef.current?.contains(document.activeElement); action.run(); if (returnFocus) returnToDash(); closePopup(); }}>
          {action.icon}
        </button>
      </div>}
    </div>;
  }

  if (!items.length) return null;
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
    {hovered && <div ref={popupRef} id={popupId} className={`toc-popup ${surfaceClass}`} role="region"
      aria-label={`Contents of ${sectionLabel(hovered)}`}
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
        {blockRows?.(item, hovered, closePopup)}
      </Fragment>)}
    </div>}
    <div className="toc-rail" style={{ "--toc-rows": railItems.length } as CSSProperties}>
      {railItems.map((item, index) => <button key={item.id} type="button" className="toc-dash"
        ref={node => { if (node) dashRefs.current.set(item.id, node); else dashRefs.current.delete(item.id); }}
        data-heading-id={item.id} data-active={item.id === activeId} data-folded={isFolded(item)} data-related={relatedIds.has(item.id)}
        aria-label={sectionLabel(item)} aria-expanded={hoveredId === item.id}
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
            event.preventDefault();
            const first = hoveredId === item.id ? popupRef.current?.querySelector<HTMLButtonElement>(".toc-item") : null;
            if (first) first.focus();
            else focusRequest.current = true;
            openPopup(item.id);
          }
        }}
        onClick={event => {
          const touch = event.detail > 0 && pressType.current === "touch";
          pressType.current = "";
          if (touch && (!pinned || hoveredId !== item.id)) { openPopup(item.id); setPinned(true); return; }
          onNavigate(item); closePopup();
        }}>
        <span style={{ "--toc-dash-width": `${DASH_WIDTHS[Math.min(item.originalLevel - minLevel, DASH_WIDTHS.length - 1)]}px` } as CSSProperties} />
      </button>)}
    </div>
  </nav>;
}
