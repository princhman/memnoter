import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { IS_IOS } from "@/lib/platform";
import { ToolButton } from "../ui/tool-button";
import type { EditorCommand } from "@pptx-editor.dev/core/contracts";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
type DrawingChoice = Extract<EditorCommand, { type: "insertShape" | "insertLine" }>;
const DrawingContext = createContext<(choice: DrawingChoice) => void>(() => {});
export const useShapeDrawing = () => useContext(DrawingContext);
export function ShapeDrawing({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<DrawingChoice | null>(null);
  return <DrawingContext value={setChoice}><DrawingStateContext value={{ choice, clear: () => setChoice(null) }}>{children}</DrawingStateContext></DrawingContext>;
}
const DrawingStateContext = createContext<{ choice: DrawingChoice | null; clear: () => void }>({ choice: null, clear: () => {} });
export function ShapeDrawingLayer({ editor }: { editor: PptxEditorInstance }) {
  const { choice, clear } = useContext(DrawingStateContext);
  const layer = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; rect: DOMRect } | null>(null);
  const [frame, setFrame] = useState<{ left: number; top: number; width: number; height: number; flipH: boolean; flipV: boolean } | null>(null);
  useLayoutEffect(() => { if (choice) layer.current?.focus(); setFrame(null); start.current = null; }, [choice]);
  if (!choice) return null;
  const cancel = () => { clear(); editor.focus(); };
  const box = (event: React.PointerEvent) => {
    const origin = start.current; if (!origin) return null;
    const { rect } = origin;
    let dx = Math.max(rect.left, Math.min(rect.right, event.clientX)) - origin.x;
    let dy = Math.max(rect.top, Math.min(rect.bottom, event.clientY)) - origin.y;
    if (event.shiftKey && choice.type === "insertLine" && Math.abs(dx) > Math.abs(dy) * 2) dy = 0;
    else if (event.shiftKey && choice.type === "insertLine" && Math.abs(dy) > Math.abs(dx) * 2) dx = 0;
    else if (event.shiftKey) { const side = Math.min(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx) * side; dy = Math.sign(dy) * side; }
    return { left: Math.min(origin.x, origin.x + dx), top: Math.min(origin.y, origin.y + dy), width: Math.abs(dx), height: Math.abs(dy), flipH: dx < 0, flipV: dy < 0 };
  };
  return <div ref={layer} role="application" aria-label="Draw shape on slide" tabIndex={-1} className="absolute inset-0 z-30 touch-none cursor-crosshair outline-none" onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); cancel(); } }} onPointerDown={event => {
    if (!event.isPrimary || event.button !== 0) return;
    const slide = layer.current?.parentElement?.querySelector(".pptx-surface__slide"); if (!slide) return;
    const rect = slide.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) { cancel(); return; }
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { x: event.clientX, y: event.clientY, rect };
  }} onPointerMove={event => { if (event.isPrimary) setFrame(box(event)); }} onPointerCancel={event => { if (event.isPrimary) cancel(); }} onPointerUp={event => {
    if (!event.isPrimary) return;
    event.preventDefault(); event.stopPropagation(); const bounds = box(event); const origin = start.current;
    if (bounds && origin && (choice.type === "insertLine" ? Math.max(bounds.width, bounds.height) > 3 : bounds.width > 3 && bounds.height > 3)) {
      const snapshot = editor.snapshot(); const historyGroup = editor.beginHistoryGroup();
      try { if (editor.exec(choice, { historyGroup }).ok) {
        const id = editor.snapshot().geometry?.nodeId;
        if (id) editor.exec({ type: "setTransforms", items: [{ nodeId: id, x: (bounds.left - origin.rect.left) / origin.rect.width * snapshot.slideWidth, y: (bounds.top - origin.rect.top) / origin.rect.height * snapshot.slideHeight, cx: bounds.width / origin.rect.width * snapshot.slideWidth, cy: bounds.height / origin.rect.height * snapshot.slideHeight, rot: 0, flipH: choice.type === "insertLine" && bounds.flipH, flipV: choice.type === "insertLine" && bounds.flipV }] }, { historyGroup });
      } } finally { historyGroup.end(); }
    }
    cancel();
  }}>{IS_IOS && <div className="absolute right-2 top-2 rounded-lg bg-background shadow-md" onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}>
    <ToolButton label="Cancel drawing" onClick={cancel}><X /></ToolButton>
  </div>}{frame && (choice.type === "insertLine" ? <svg className="pointer-events-none fixed overflow-visible" style={{ left: frame.left, top: frame.top, width: Math.max(1, frame.width), height: Math.max(1, frame.height) }}><line x1={frame.flipH ? frame.width : 0} y1={frame.flipV ? frame.height : 0} x2={frame.flipH ? 0 : frame.width} y2={frame.flipV ? 0 : frame.height} stroke="var(--primary)" strokeWidth={2} /></svg> : <div className="pointer-events-none fixed bg-primary/15 outline-1 outline-primary" style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height }} />)}</div>;
}
