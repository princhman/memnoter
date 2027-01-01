import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { useLayoutEffect, useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { Move, Trash2 } from "lucide-react";
import { ToolButton } from "./ui/tool-button";
import { pdfInkColor, simplifyInk, type InkPoint, type PdfCanvasMark, type PdfCanvasMarkInput, type PdfTextBoxPatch } from "@/lib/pdf-canvas-marks";
export const PDF_CANVAS_MARGIN = 600;
export const writingMargin = (width: number) => width * 0.5;
const textControlSize = IS_IPAD ? 44 : 24;

// Room for some text beside the Move and Delete buttons.
const minTextBoxWidth = 2 * textControlSize + 72 + 2;

export function pdfTextBoxWidth(zoom: number, editing: boolean, resized?: number) {
  return Math.max(resized ?? 220 * zoom, editing ? minTextBoxWidth : 0);
}

export type PdfCanvasTool = "read" | "pen" | "eraser" | "text" | "pan";
export type CanvasActions = {
  create: (input: PdfCanvasMarkInput) => string;
  remove: (mark: PdfCanvasMark) => void;
  reshape: (id: string, before: PdfTextBoxPatch, after: PdfTextBoxPatch) => void;
  update: (id: string, patch: { body: string }) => void;
};
function PdfTextBox({ body, zoom, tool, available, boxWidth, ...props }: React.ComponentProps<"textarea"> & {
  body: string; zoom: number; tool: PdfCanvasTool; available: number; boxWidth: number;
}) {
  const controls = tool === "text";
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    // Measure at the actual wrapping width, including when the tool buttons hide.
    element.style.height = "0px";
    element.style.height = `${element.scrollHeight}px`;
    // A very long box must not cover subsequent pages. Let the reader scroll
    // just that box when its text cannot fit in the remaining page height.
    element.style.pointerEvents = tool === "read" && element.scrollHeight > element.clientHeight + 1 ? "auto" : "";
  }, [body, zoom, tool, available, boxWidth]);
  const limitHeight = (height: number) => `min(${height}px, var(--pdf-edit-height, ${height}px))`;
  return <textarea {...props} ref={input} value={body} className="block min-w-0 flex-1 resize-none overflow-y-auto bg-transparent outline-none"
    style={{ padding: 8 * zoom, minHeight: limitHeight(Math.max(controls ? 32 : 0, 80 * zoom)), maxHeight: limitHeight(Math.max(0, available)) }} />;
}

// Follows one captured pointer from a box control. A cancelled drag changes nothing.
function dragFrom(event: PointerEvent<HTMLElement>, onMove: (dx: number, dy: number) => void, onEnd: (dx: number, dy: number, dropped: boolean) => void) {
  event.preventDefault();
  const target = event.currentTarget;
  const { clientX, clientY, pointerId } = event;
  target.setPointerCapture(pointerId);
  const move = (next: globalThis.PointerEvent) => {
    if (next.pointerId === pointerId) onMove(next.clientX - clientX, next.clientY - clientY);
  };
  const end = (next: globalThis.PointerEvent) => {
    if (next.pointerId !== pointerId) return;
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", end);
    target.removeEventListener("lostpointercapture", end);
    onEnd(next.clientX - clientX, next.clientY - clientY, next.type === "pointerup");
  };
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", end);
  target.addEventListener("lostpointercapture", end);
}

export function PdfCanvasLayer({ page, width, height, zoom, tool, color, inkWidth, marks, actions, disabled }: { page: number; width: number; height: number; zoom: number; tool: PdfCanvasTool; color: string; inkWidth: number; marks: readonly PdfCanvasMark[]; actions: CanvasActions; disabled: boolean }) {
  const clipId = useId();
  const gutter = IS_IOS && !IS_IPAD
    ? 0
    // Keep older strokes outside the writing area erasable.
    : tool === "eraser" ? Math.max(PDF_CANVAS_MARGIN * zoom, writingMargin(width)) : writingMargin(width);
  const host = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ pointer: number; points: InkPoint[]; erased: Set<string> } | null>(null);
  const textTap = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<InkPoint[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const showTextControls = tool === "text";
  const enabled = !disabled && (tool === "pen" || tool === "eraser" || tool === "text");
  useEffect(() => {
    if (!IS_IPAD || !editing) return;
    const viewport = host.current?.closest<HTMLElement>(".pdf-viewport");
    if (!viewport) return;
    let frame = 0;
    let focused: HTMLTextAreaElement | null = null;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const input = host.current?.querySelector<HTMLTextAreaElement>('textarea:focus');
        if (!input) return;
        focused = input;
        const visible = viewport.getBoundingClientRect();
        const bottom = Math.min(visible.bottom, window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : visible.bottom);
        // At high zoom the keyboard can leave less room than the box minimum.
        input.style.setProperty("--pdf-edit-height", `${Math.max(32, bottom - visible.top - 16)}px`);
        const bounds = input.getBoundingClientRect();
        if (bounds.bottom > bottom - 8) viewport.scrollTop += bounds.bottom - bottom + 8;
        else if (bounds.top < visible.top + 8) viewport.scrollTop += bounds.top - visible.top - 8;
        if (bounds.right > visible.right - 8) viewport.scrollLeft += bounds.right - visible.right + 8;
        else if (bounds.left < visible.left + 8) viewport.scrollLeft += bounds.left - visible.left - 8;
      });
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(viewport);
    window.visualViewport?.addEventListener("resize", reveal);
    reveal();
    return () => { focused?.style.removeProperty("--pdf-edit-height"); cancelAnimationFrame(frame); observer.disconnect(); window.visualViewport?.removeEventListener("resize", reveal); };
  }, [editing]);
  function position(event: PointerEvent): InkPoint {
    const bounds = host.current!.getBoundingClientRect();
    const x = event.clientX - bounds.left - gutter;
    // Pointer capture keeps delivering moves beyond the writing surface.
    const localX = tool === "pen" ? Math.max(-gutter, Math.min(width + gutter, x)) : x;
    return { x: localX / width, y: (event.clientY - bounds.top) / height };
  }
  function erase(p: InkPoint) {
    for (const mark of marks) {
      if (mark.kind !== "ink" || gesture.current?.erased.has(mark.id)) continue;
      const hit = mark.points.some((a, index) => {
        const b = mark.points[index + 1] ?? a;
        const dx = (b.x - a.x) * width, dy = (b.y - a.y) * height;
        const px = (p.x - a.x) * width, py = (p.y - a.y) * height;
        const fraction = dx || dy ? Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy))) : 0;
        return Math.hypot(px - fraction * dx, py - fraction * dy) < 14;
      });
      if (hit) { gesture.current?.erased.add(mark.id); actions.remove(mark); }
    }
  }
  const path = (points: readonly InkPoint[]) => points.map((p, i) => `${i ? "L" : "M"}${gutter + p.x * width},${p.y * height}`).join(" ") + (points.length === 1 ? "l0.01,0" : "");
  return <div ref={host} className="absolute top-0 z-10" style={{ overflow: IS_IOS && !IS_IPAD ? "hidden" : undefined, left: -gutter, width: width + 2 * gutter, height, pointerEvents: enabled ? "auto" : "none", touchAction: enabled && !IS_IPAD ? "none" : undefined, cursor: tool === "text" ? "text" : "crosshair" }}
    onPointerDown={event => {
      if (!enabled || event.button !== 0) return;
      if (IS_IPAD) {
        if (gesture.current) return;
        if (tool === "text") { textTap.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY }; return; }
        if (event.pointerType !== "pen") return;
        event.currentTarget.dataset.pdfPencilActive = "true";
      }
      event.preventDefault(); event.stopPropagation();
      host.current?.closest<HTMLElement>(".pdf-viewport")?.focus({ preventScroll: true });
      const p = position(event);
      if (tool === "text") {
        setEditing(actions.create({ kind: "text", page, color, ...p, body: "" })); return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { pointer: event.pointerId, points: [p], erased: new Set() };
      if (tool === "eraser") erase(p); else setDraft([p]);
    }} onPointerMove={event => {
      const current = gesture.current;
      if (textTap.current?.pointer === event.pointerId && Math.hypot(event.clientX - textTap.current.x, event.clientY - textTap.current.y) > 8) textTap.current = null;
      if (!current || current.pointer !== event.pointerId) return;
      const p = position(event);
      if (tool === "eraser") erase(p);
      else { current.points.push(p); setDraft([...current.points]); }
    }} onPointerUp={event => {
      if (textTap.current?.pointer === event.pointerId) {
        const tap = textTap.current; textTap.current = null;
        if (enabled && tool === "text" && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 8) setEditing(actions.create({ kind: "text", page, color, ...position(event), body: "" }));
        return;
      }
      const current = gesture.current;
      if (!current || current.pointer !== event.pointerId) return;
      delete event.currentTarget.dataset.pdfPencilActive;
      gesture.current = null;
      if (tool === "pen" && !disabled) actions.create({ kind: "ink", page, color, width: Math.min(.1, inkWidth / width), points: simplifyInk([...current.points, position(event)]) });
      setDraft([]);
    }} onPointerCancel={event => {
      if (textTap.current?.pointer === event.pointerId) textTap.current = null;
      if (IS_IPAD && gesture.current?.pointer !== event.pointerId) return;
      delete event.currentTarget.dataset.pdfPencilActive; gesture.current = null; setDraft([]);
    }}>
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      <defs><clipPath id={clipId}><rect x={gutter} y={0} width={width} height={height} /></clipPath></defs>
      {[...marks.filter(mark => mark.kind === "ink").map(mark => ({ id: mark.id, points: mark.points, color: mark.color, width: mark.width * width })), ...(draft.length ? [{ id: "draft", points: draft, color, width: inkWidth }] : [])].map(mark => <g key={mark.id} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth={mark.width}>
        {IS_IPAD ? <path d={path(mark.points)} stroke={pdfInkColor(mark.color)} /> : <>
          <path d={path(mark.points)} className="pdf-off-page-ink" style={{ color: pdfInkColor(mark.color) }} />
          <path d={path(mark.points)} clipPath={`url(#${clipId})`} stroke={pdfInkColor(mark.color)} />
        </>}
      </g>)}
    </svg>
    {/* Text inputs need an edge against the off-page workspace in both themes. */}
    {marks.map(mark => {
      if (mark.kind !== "text") return null;
      // iPhone can't scroll past the page edge, so a box wraps there instead, and one
      // starting too close to fit is shown further left. Its saved place stays.
      const iPhone = IS_IOS && !IS_IPAD;
      const savedWidth = mark.width === undefined ? undefined : mark.width * width;
      const fitted = iPhone
        ? Math.min(savedWidth ?? pdfTextBoxWidth(zoom, false), Math.max(minTextBoxWidth, width * (1 - mark.x))) : savedWidth;
      const boxWidth = resizing?.id === mark.id ? resizing.width : pdfTextBoxWidth(zoom, showTextControls, fitted);
      const x = iPhone ? Math.min(mark.x, 1 - boxWidth / width) : mark.x;
      return <div key={mark.id} className="group absolute flex items-start rounded border border-border bg-background text-foreground shadow-sm" style={{ transform: moving?.id === mark.id ? `translate(${moving.dx}px, ${moving.dy}px)` : undefined, left: gutter + x * width, top: mark.y * height, width: boxWidth, pointerEvents: tool === "text" && !disabled ? "auto" : "none", fontSize: 16 * zoom }} onPointerDown={event => event.stopPropagation()}> {/* lint-allow: surface-outline, PDF text input contrast */}
      <PdfTextBox boxWidth={boxWidth} aria-label="PDF text box" maxLength={20000} autoFocus={editing === mark.id} readOnly={disabled || tool !== "text"} body={mark.body} tool={tool} available={height * (1 - mark.y) - 2} zoom={zoom}
        onFocus={() => setEditing(mark.id)} onChange={event => actions.update(mark.id, { body: event.target.value })} />
      {showTextControls && <div className="flex shrink-0">
        <ToolButton style={IS_IPAD ? { minWidth: textControlSize, minHeight: textControlSize, touchAction: "none" } : undefined} size="icon-xs" label="Move text box" onPointerDown={event => {
          if (!enabled || event.button !== 0) return;
          dragFrom(event, (dx, dy) => setMoving({ id: mark.id, dx, dy }), (dx, dy, dropped) => {
            setMoving(null);
            if (dropped) actions.reshape(mark.id, { x: mark.x, y: mark.y }, { x: x + dx / width, y: mark.y + dy / height });
          });
        }}><Move /></ToolButton>
        <ToolButton style={IS_IPAD ? { minWidth: textControlSize, minHeight: textControlSize } : undefined} size="icon-xs" label="Delete text box" onClick={() => actions.remove(mark)}><Trash2 /></ToolButton>
      </div>}
      {!IS_IOS && showTextControls && !disabled && <button type="button" tabIndex={-1} aria-label="Resize text box"
        className={`absolute right-0 bottom-0 flex size-4 cursor-nwse-resize touch-none items-end justify-end p-0.5 text-muted-foreground group-hover:opacity-100 ${resizing?.id === mark.id ? "opacity-100" : "opacity-0"}`}
        onPointerDown={event => {
          if (!enabled || event.button !== 0) return;
          // Never narrower than the controls, never wider than two pages.
          const widthAt = (dx: number) => Math.max(minTextBoxWidth, Math.min(2 * width, boxWidth + dx));
          dragFrom(event, dx => setResizing({ id: mark.id, width: widthAt(dx) }), (dx, _, dropped) => {
            setResizing(null);
            if (dropped && widthAt(dx) !== boxWidth) actions.reshape(mark.id, { width: mark.width ?? null }, { width: widthAt(dx) / width });
          });
        }}>
        <svg viewBox="0 0 8 8" className="size-2" aria-hidden="true"><path d="M7 1 1 7M7 4.5 4.5 7" stroke="currentColor" strokeLinecap="round" /></svg>
      </button>}
    </div>;
    })}
  </div>;
}
