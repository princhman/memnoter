import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
const DrawingContext = createContext<(preset: string) => void>(() => {});
export const useShapeDrawing = () => useContext(DrawingContext);
export function ShapeDrawing({ children }: { children: ReactNode }) {
  const [preset, setPreset] = useState<string | null>(null);
  return <DrawingContext value={setPreset}><DrawingStateContext value={{ preset, clear: () => setPreset(null) }}>{children}</DrawingStateContext></DrawingContext>;
}
const DrawingStateContext = createContext<{ preset: string | null; clear: () => void }>({ preset: null, clear: () => {} });
export function ShapeDrawingLayer({ editor }: { editor: PptxEditorInstance }) {
  const { preset, clear } = useContext(DrawingStateContext);
  const layer = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; rect: DOMRect } | null>(null);
  const [frame, setFrame] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => { if (preset) layer.current?.focus(); setFrame(null); start.current = null; }, [preset]);
  if (!preset) return null;
  const cancel = () => { clear(); editor.focus(); };
  const box = (event: React.PointerEvent) => {
    const origin = start.current; if (!origin) return null;
    const { rect } = origin;
    let dx = Math.max(rect.left, Math.min(rect.right, event.clientX)) - origin.x;
    let dy = Math.max(rect.top, Math.min(rect.bottom, event.clientY)) - origin.y;
    if (event.shiftKey) { const side = Math.min(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx) * side; dy = Math.sign(dy) * side; }
    return { left: Math.min(origin.x, origin.x + dx), top: Math.min(origin.y, origin.y + dy), width: Math.abs(dx), height: Math.abs(dy) };
  };
  return <div ref={layer} role="application" aria-label="Draw shape on slide" tabIndex={-1} className="absolute inset-0 z-30 cursor-crosshair outline-none" onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); cancel(); } }} onPointerDown={event => {
    const slide = layer.current?.parentElement?.querySelector(".pptx-surface__slide"); if (!slide) return;
    const rect = slide.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) { cancel(); return; }
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { x: event.clientX, y: event.clientY, rect };
  }} onPointerMove={event => setFrame(box(event))} onPointerCancel={cancel} onPointerUp={event => {
    event.preventDefault(); event.stopPropagation(); const bounds = box(event); const origin = start.current;
    if (bounds && origin && bounds.width > 3 && bounds.height > 3) {
      const snapshot = editor.snapshot(); const historyGroup = editor.beginHistoryGroup();
      try { if (editor.exec({ type: "insertShape", preset }, { historyGroup }).ok) {
        const id = editor.snapshot().geometry?.nodeId;
        if (id) editor.exec({ type: "setTransform", nodeId: id, x: (bounds.left - origin.rect.left) / origin.rect.width * snapshot.slideWidth, y: (bounds.top - origin.rect.top) / origin.rect.height * snapshot.slideHeight, cx: bounds.width / origin.rect.width * snapshot.slideWidth, cy: bounds.height / origin.rect.height * snapshot.slideHeight, rot: 0 }, { historyGroup });
      } } finally { historyGroup.end(); }
    }
    cancel();
  }}>{frame && <div className="pointer-events-none fixed bg-primary/15 outline-1 outline-primary" style={frame} />}</div>;
}
