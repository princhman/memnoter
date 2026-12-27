import { useCallback, useEffect, useId, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { DockedPaneContext, setDockedPanel } from "@/lib/side-panel";
import { useChatShowing } from "@/lib/agent/settings";
import { useOverlayPanel } from "./side-panel-tabs";
import { cn } from "@/lib/utils";

// Leave room for the main content when the container can fit both panes.
const MIN_MAIN = 360;
const clampWidth = (width: number) => Math.max(320, Math.min(4000, width));
const paneWidth = (width: number) => `min(${width}px, max(320px, calc(100% - ${MIN_MAIN}px)))`;

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

export function ResizablePdfPane({ width, onWidthChange, label, dividerLabel, paneRef, chat, panel = chat, hidden, children }: {
  width: number;
  onWidthChange: (width: number) => void;
  label: string;
  dividerLabel?: string;
  paneRef?: Ref<HTMLElement>;
  /** The agent chat itself; every other pane gives way while it shows. */
  chat?: boolean;
  /** Part of the tabbed side panel, which lies over a narrow window. */
  panel?: boolean;
  hidden?: boolean;
  children: ReactNode;
}) {
  const covered = useChatShowing() && !chat;
  // Kept at its size and mounted, so scroll positions and open files stay.
  const concealed = hidden || covered;
  const overlay = useOverlayPanel() && panel;
  const docked = !!panel && !concealed && !overlay;
  const aside = useRef<HTMLElement | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    const element = aside.current;
    if (!docked || !element) return;
    const measure = () => {
      const inset = element.closest<HTMLElement>("[data-slot=sidebar-inset]") ?? document.documentElement;
      const divider = element.previousElementSibling?.getAttribute("role") === "separator" ? element.previousElementSibling.getBoundingClientRect().width : 0;
      setDockedPanel(id, Math.round(inset.getBoundingClientRect().right - element.getBoundingClientRect().left + divider));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); setDockedPanel(id, null); };
  }, [docked, id]);
  if (overlay) return <aside ref={paneRef} aria-label={label} data-side-panel className={cn("fixed inset-y-0 right-0 z-[60] flex w-[min(400px,100%)] flex-col bg-background pt-1 shadow-2xl", concealed && "pointer-events-none invisible **:transition-none!")}>{children}</aside>;
  return <>
    {!concealed && <PdfPaneDivider label={dividerLabel} width={width} onWidthChange={onWidthChange} />}
    <aside ref={element => { aside.current = element; assignRef(paneRef, element); }} aria-label={label} data-side-panel={panel || undefined} className={cn("flex min-h-0 shrink-0 flex-col bg-background", concealed && "pointer-events-none invisible absolute inset-y-0 right-0 -z-10 opacity-0 **:transition-none!")} style={{ width: paneWidth(width) }}>
      <DockedPaneContext.Provider value={docked}>{children}</DockedPaneContext.Provider>
    </aside>
  </>;
}

export function PdfPaneDivider({ width, onWidthChange, touchMax, label = "Resize files panel" }: {
  label?: string;
  width: number;
  onWidthChange: (width: number) => void;
  touchMax?: number;
}) {
  const guide = useRef<HTMLDivElement>(null);
  const resize = useRef<{ pointer: number; element: HTMLDivElement; width: number; right: number; grab: number; left: number; dividerWidth: number; maxWidth: number; cleanup: () => void } | null>(null);
  const finishResize = useCallback((commit = true) => {
    const drag = resize.current;
    if (!drag) return;
    resize.current = null;
    drag.cleanup();
    if (drag.element.hasPointerCapture(drag.pointer)) drag.element.releasePointerCapture(drag.pointer);
    if (commit) onWidthChange(drag.width);
  }, [onWidthChange]);
  useEffect(() => () => finishResize(false), [finishResize]);
  return <div role="separator" aria-label={label} aria-orientation="vertical" aria-valuenow={width} aria-valuemin={320} aria-valuemax={touchMax ?? 4000} tabIndex={0} className={touchMax ? "native-file-divider" : "relative z-20 w-1 shrink-0 touch-none cursor-col-resize bg-border hover:bg-primary focus-visible:bg-primary focus-visible:outline-none"} onKeyDown={event => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); finishResize(false); onWidthChange(clampWidth(width + (event.key === "ArrowLeft" ? 20 : -20))); }
    }} onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || resize.current) return;
      event.preventDefault(); event.stopPropagation();
      const element = event.currentTarget;
      const parent = element.parentElement;
      const preview = guide.current;
      if (!parent || !preview) return;
      const bounds = element.getBoundingClientRect();
      const right = parent.getBoundingClientRect().right;
      preview.style.transform = "translate3d(0, 0, 0)";
      preview.hidden = false;
      element.setPointerCapture(event.pointerId);
      // Override explicit textLayer selection rules too, including WebKit's.
      // Removing this sheet restores existing styles without rewriting them.
      const sheet = document.createElement("style");
      sheet.textContent = "html, html body, html body * { user-select: none !important; -webkit-user-select: none !important; cursor: col-resize !important; }";
      document.head.append(sheet);
      const preventSelection = (event: Event) => event.preventDefault();
      document.addEventListener("selectstart", preventSelection, true);
      document.addEventListener("dragstart", preventSelection, true);
      resize.current = { pointer: event.pointerId, element, width, right, grab: touchMax ? bounds.right - event.clientX : 0, left: bounds.left, dividerWidth: bounds.width,
        maxWidth: Math.max(320, right - parent.getBoundingClientRect().left - MIN_MAIN), cleanup: () => {
        preview.hidden = true;
        preview.style.removeProperty("transform");
        sheet.remove();
        document.removeEventListener("selectstart", preventSelection, true);
        document.removeEventListener("dragstart", preventSelection, true);
      } };
    }} onPointerMove={event => {
      const drag = resize.current;
      if (!drag || drag.pointer !== event.pointerId) return;
      event.preventDefault(); event.stopPropagation();
      drag.width = clampWidth(drag.right - event.clientX - drag.grab);
      // Preview the final boundary without resizing either viewport or canvas.
      const offset = drag.right - Math.min(drag.width, drag.maxWidth) - drag.dividerWidth - drag.left;
      if (guide.current) guide.current.style.transform = `translate3d(${offset}px, 0, 0)`;
    }} onPointerUp={event => {
      if (resize.current?.pointer !== event.pointerId) return;
      event.preventDefault(); event.stopPropagation(); finishResize();
    }} onPointerCancel={event => { if (resize.current?.pointer === event.pointerId) finishResize(false); }}
    onLostPointerCapture={event => { if (resize.current?.pointer === event.pointerId) finishResize(false); }}
    onClick={event => { event.preventDefault(); event.stopPropagation(); }}>
      <div ref={guide} hidden aria-hidden="true" className="pointer-events-none absolute inset-0 z-50 bg-primary shadow-sm" style={{ transition: "none", willChange: "transform" }} />
    </div>;
}
