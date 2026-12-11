import { IS_IOS, IS_IPAD } from "@/lib/platform";
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { Move, Trash2 } from "lucide-react";
import { ToolButton } from "./ui/tool-button";
import { pdfInkColor, simplifyInk, type InkPoint, type PdfCanvasMark, type PdfCanvasMarkInput } from "@/lib/pdf-canvas-marks";
export const PDF_CANVAS_MARGIN = 600;

export type PdfCanvasTool = "read" | "pen" | "eraser" | "text" | "pan";
export type CanvasActions = {
  create: (input: PdfCanvasMarkInput) => string;
  remove: (mark: PdfCanvasMark) => void;
  update: (id: string, patch: { x?: number; y?: number; body?: string }) => void;
};
export function PdfCanvasLayer({ page, width, height, zoom, tool, color, marks, actions, disabled }: { page: number; width: number; height: number; zoom: number; tool: PdfCanvasTool; color: string; marks: readonly PdfCanvasMark[]; actions: CanvasActions; disabled: boolean }) {
  const clipId = useId();
  const gutter = IS_IOS && !IS_IPAD ? 0 : PDF_CANVAS_MARGIN * zoom;
  const host = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ pointer: number; points: InkPoint[]; erased: Set<string> } | null>(null);
  const textTap = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<InkPoint[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const showTextControls = tool === "text";
  const textControlSize = IS_IPAD ? 44 : 24;
  const enabled = !disabled && (tool === "pen" || tool === "eraser" || tool === "text");
  useEffect(() => {
    if (!IS_IPAD || !editing) return;
    const viewport = host.current?.closest<HTMLElement>(".pdf-viewport");
    if (!viewport) return;
    let frame = 0;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const input = host.current?.querySelector<HTMLTextAreaElement>('textarea:focus');
        if (!input) return;
        const bounds = input.getBoundingClientRect(), visible = viewport.getBoundingClientRect();
        const bottom = Math.min(visible.bottom, window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : visible.bottom);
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
    return () => { cancelAnimationFrame(frame); observer.disconnect(); window.visualViewport?.removeEventListener("resize", reveal); };
  }, [editing]);
  function position(event: PointerEvent): InkPoint {
    const bounds = host.current!.getBoundingClientRect();
    return { x: (event.clientX - bounds.left - gutter) / width, y: (event.clientY - bounds.top) / height };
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
      if (tool === "pen" && !disabled) actions.create({ kind: "ink", page, color, width: 2.5 / width, points: simplifyInk([...current.points, position(event)]) });
      setDraft([]);
    }} onPointerCancel={event => {
      if (textTap.current?.pointer === event.pointerId) textTap.current = null;
      if (IS_IPAD && gesture.current?.pointer !== event.pointerId) return;
      delete event.currentTarget.dataset.pdfPencilActive; gesture.current = null; setDraft([]);
    }}>
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      <defs><clipPath id={clipId}><rect x={gutter} y={0} width={width} height={height} /></clipPath></defs>
      {[...marks.filter(mark => mark.kind === "ink").map(mark => ({ id: mark.id, points: mark.points, color: mark.color, width: mark.width * width })), ...(draft.length ? [{ id: "draft", points: draft, color, width: 2.5 }] : [])].map(mark => <g key={mark.id} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth={mark.width}>
        <path d={path(mark.points)} className="pdf-off-page-ink" style={{ color: pdfInkColor(mark.color) }} />
        <path d={path(mark.points)} clipPath={`url(#${clipId})`} stroke={pdfInkColor(mark.color)} />
      </g>)}
    </svg>
    {/* Text inputs need an edge against the off-page workspace in both themes. */}
    {marks.map(mark => mark.kind === "text" && <div key={mark.id} className="absolute flex items-start rounded border border-border bg-background text-foreground shadow-sm" style={{ left: gutter + mark.x * width, top: mark.y * height, width: 220 * zoom, minWidth: showTextControls ? 2 * textControlSize + 72 + 2 : undefined, pointerEvents: tool === "text" && !disabled ? "auto" : "none", fontSize: 16 * zoom }} onPointerDown={event => event.stopPropagation()}> {/* lint-allow: surface-outline, PDF text input contrast */}
      <textarea aria-label="PDF text box" maxLength={20000} autoFocus={editing === mark.id} readOnly={disabled || tool !== "text"} value={mark.body} onFocus={() => setEditing(mark.id)} onChange={event => actions.update(mark.id, { body: event.target.value })} className="block min-w-0 flex-1 resize-none bg-transparent outline-none" style={{ padding: 8 * zoom, minHeight: showTextControls ? 32 : undefined, height: Math.max(80, (mark.body.split("\n").length + 1) * 24) * zoom }} />
      {showTextControls && <div className="flex shrink-0">
        <ToolButton style={IS_IPAD ? { minWidth: textControlSize, minHeight: textControlSize, touchAction: "none" } : undefined} size="icon-xs" label="Move text box" onPointerDown={event => {
          event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
          const start = { x: event.clientX, y: event.clientY };
          const target = event.currentTarget;
          const move = (next: globalThis.PointerEvent) => { actions.update(mark.id, { x: mark.x + (next.clientX - start.x) / width, y: mark.y + (next.clientY - start.y) / height }); };
          const end = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", end); target.removeEventListener("pointercancel", end); };
          target.addEventListener("pointermove", move); target.addEventListener("pointerup", end); target.addEventListener("pointercancel", end);
        }}><Move /></ToolButton>
        <ToolButton style={IS_IPAD ? { minWidth: textControlSize, minHeight: textControlSize } : undefined} size="icon-xs" label="Delete text box" onClick={() => actions.remove(mark)}><Trash2 /></ToolButton>
      </div>}
    </div>)}
  </div>;
}
