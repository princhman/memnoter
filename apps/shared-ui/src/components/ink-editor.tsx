// Portable ink tools shared by a note's drawing editor and handwriting
// documents: pens, erasers, lasso, undo and the floating ink toolbar.
import { COLORS, InkDot, InkChoices, toolButtonClass } from "./ink-choices";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { hitInk, eraseInkPixels, insideLasso, lassoInk, translateInk, type InkPosition, type InkDocument, type InkStroke } from "@/lib/portable-ink";
import { Popover } from "@base-ui/react/popover";
import { Check, Eraser, Highlighter, Lasso, Pencil, PenLine, Redo2, Undo2 } from "lucide-react";
import { Button } from "./ui/button";
import { menuRowClass, surfaceClass } from "./ui/surface";

const PENS = { pen: { label: "Pen", Icon: PenLine }, pencil: { label: "Pencil", Icon: Pencil }, marker: { label: "Marker", Icon: Highlighter } } as const;
export type InkTool = InkStroke["tool"] | "eraser" | "lasso";
export type InkSelection = { indices: Set<number>; loop: InkPosition[] };
type Gesture = {
  id: number; before: InkDocument; stroke: InkStroke | null; last?: InkPosition;
  loop?: InkPosition[]; move?: InkSelection; origin?: InkPosition;
};

/**
 * `toPoint` maps a pointer to paper coordinates. `update` receives every
 * accepted change; the editor keeps the undo history.
 */
export function useInkEditor({ ink, current, update, toPoint, disabled }: {
  ink: InkDocument;
  current: RefObject<InkDocument>;
  update(next: InkDocument): void;
  toPoint(e: PointerEvent): InkPosition;
  disabled: boolean;
}) {
  const [undoStack, setUndo] = useState<InkDocument[]>([]), [redoStack, setRedo] = useState<InkDocument[]>([]);
  const [tool, setTool] = useState<InkTool>("pen"), [color, setColor] = useState(COLORS[0].value), [width, setWidth] = useState(4), [touch, setTouch] = useState(false);
  const [pen, setPen] = useState<keyof typeof PENS>("pen");
  const [eraser, setEraser] = useState<"object" | "pixel">("object");
  const [eraserSize, setEraserSize] = useState(24);
  const [selection, setSelection] = useState<InkSelection | null>(null);
  const [lasso, setLasso] = useState<InkPosition[]>([]);
  const gesture = useRef<Gesture | null>(null);

  const record = (before: InkDocument) => { setUndo(stack => [...stack, before]); setRedo([]); };
  /** Applies a whole-document change as one undo step. */
  const edit = (next: InkDocument) => { record(current.current); update(next); };
  const clearSelection = () => { setSelection(null); setLasso([]); };
  const chooseTool = (next: InkTool) => { clearSelection(); setTool(next); };
  const cancel = () => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setLasso([]);
    if (g.move) setSelection(g.move);
    if (current.current !== g.before) update(g.before);
  };
  const undo = () => {
    if (!undoStack.length) return;
    clearSelection();
    const previous = undoStack[undoStack.length - 1];
    setRedo([...redoStack, current.current]); setUndo(undoStack.slice(0, -1)); update(previous);
  };
  const redo = () => {
    if (!redoStack.length) return;
    clearSelection();
    const next = redoStack[redoStack.length - 1];
    setUndo([...undoStack, current.current]); setRedo(redoStack.slice(0, -1)); update(next);
  };
  const deleteSelection = () => {
    if (!selection || gesture.current) return false;
    const doc = current.current;
    edit({ ...doc, portable: { ...doc.portable, strokes: doc.portable.strokes.filter((_, i) => !selection.indices.has(i)) } });
    clearSelection();
    return true;
  };
  const sample = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    const point = toPoint(e);
    const { x, y } = point;
    const last = g.last ?? point;
    if (g.last && x === last.x && y === last.y && !g.stroke) return;
    g.last = point;
    const doc = current.current;
    const replace = (strokes: InkDocument["portable"]["strokes"]) =>
      update({ ...doc, portable: { ...doc.portable, strokes } });
    if (g.loop) {
      g.loop.push(point);
      setLasso([...g.loop]);
    } else if (g.move && g.origin) {
      const dx = x - g.origin.x, dy = y - g.origin.y;
      const { indices, loop } = g.move;
      if (!dx && !dy) {
        if (doc !== g.before) update(g.before);
        setSelection(g.move);
        return;
      }
      const strokes = g.before.portable.strokes.map((stroke, i) => indices.has(i) ? translateInk(stroke, dx, dy) : stroke);
      replace(strokes);
      setSelection({ indices, loop: loop.map(p => ({ x: p.x + dx, y: p.y + dy })) });
    } else if (g.stroke) {
      g.stroke.points.push({ x, y, pressure: e.pointerType === "mouse" ? .75 : Math.max(.05, e.pressure) });
      replace([...g.before.portable.strokes, g.stroke]);
    } else {
      const original = doc.portable.strokes;
      const strokes = eraser === "pixel"
        ? original.flatMap(stroke => eraseInkPixels(stroke, last, point, eraserSize / 2))
        : original.filter(stroke => !hitInk(stroke, x, y));
      if (eraser === "pixel" && strokes.length === original.length && strokes.every((stroke, i) => stroke === original[i])) return;
      if (eraser === "pixel" && (strokes.length > 20000 || strokes.reduce((count, stroke) => count + stroke.points.length, 0) > 500000
        || strokes.reduce((count, stroke) => count + ("kind" in stroke
          ? (stroke.mask?.length ?? 0) + (stroke.cuts?.reduce((sum, cut) => sum + cut.length, 0) ?? 0) : 0), 0) > 500000)) return;
      replace(strokes);
    }
  };
  /** Whether a touch should draw rather than scroll or pan. */
  const drawsWith = (e: ReactPointerEvent) => e.pointerType !== "touch" || (touch && e.isPrimary && e.width <= 30 && e.height <= 30);
  const pointer = {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (disabled || gesture.current || e.button !== 0 || !drawsWith(e)) return;
      e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
      const g: Gesture = {
        id: e.pointerId, before: current.current, stroke: tool === "eraser" || tool === "lasso" ? null : { tool, color, width, points: [] },
      };
      if (tool === "lasso") {
        const point = toPoint(e.nativeEvent);
        if (selection && insideLasso(point, selection.loop)) {
          g.move = selection;
          g.origin = point;
        } else {
          clearSelection();
          g.loop = [];
        }
      }
      gesture.current = g;
      sample(e.nativeEvent);
    },
    onPointerMove(e: ReactPointerEvent) {
      if (gesture.current?.id !== e.pointerId) return;
      const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const event of events.length ? events : [e.nativeEvent]) sample(event);
    },
    onPointerUp(e: ReactPointerEvent) {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      sample(e.nativeEvent);
      gesture.current = null;
      if (g.loop && g.loop.length >= 3) {
        const loop = g.loop;
        const indices = new Set<number>();
        g.before.portable.strokes.forEach((stroke, i) => { if (lassoInk(stroke, loop)) indices.add(i); });
        if (indices.size) setSelection({ indices, loop });
      }
      setLasso([]);
      if (current.current !== g.before) record(g.before);
    },
    onPointerCancel(e: ReactPointerEvent) { if (gesture.current?.id === e.pointerId) cancel(); },
    onLostPointerCapture(e: ReactPointerEvent) { if (gesture.current?.id === e.pointerId) cancel(); },
  };
  return {
    ink, tool, chooseTool, pen, setPen, color, setColor, width, setWidth, touch, setTouch, eraser, setEraser, eraserSize, setEraserSize,
    selection, lasso, clearSelection, cancel, edit, deleteSelection, pointer, drawsWith,
    /** The stroke being drawn, if a pen gesture is in progress. */
    liveStroke: () => gesture.current?.stroke ?? null,
    gestureBase: () => gesture.current?.before ?? null,
    busy: () => gesture.current !== null,
    undo, redo, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, disabled,
  };
}
export type InkEditor = ReturnType<typeof useInkEditor>;

/** Outlines the lasso being drawn, or fills the selected region. */
export function paintLasso(canvas: HTMLCanvasElement, editor: InkEditor, toCanvas: (p: InkPosition) => InkPosition) {
  const loop = editor.lasso.length ? editor.lasso : editor.selection?.loop;
  const ctx = canvas.getContext("2d");
  if (!loop?.length || !ctx) return;
  const accent = getComputedStyle(canvas).getPropertyValue("--primary").trim();
  ctx.save();
  ctx.beginPath();
  const first = toCanvas(loop[0]);
  ctx.moveTo(first.x, first.y);
  for (const p of loop.slice(1)) { const q = toCanvas(p); ctx.lineTo(q.x, q.y); }
  if (!editor.lasso.length) {
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.globalAlpha = .12;
    ctx.fill("evenodd");
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5 * (canvas.width / canvas.getBoundingClientRect().width || 1);
  ctx.setLineDash([5, 4].map(n => n * (canvas.width / canvas.getBoundingClientRect().width || 1)));
  ctx.stroke();
  ctx.restore();
}

export function InkToolbar({ editor, container, annotationActions }: { editor: InkEditor; container: RefObject<HTMLElement | null>; annotationActions?: ReactNode }) {
  const annotation = !!annotationActions;
  const [penMenuOpen, setPenMenuOpen] = useState(false);
  const [eraserMenuOpen, setEraserMenuOpen] = useState(false);
  const { tool, pen, chooseTool, disabled } = editor;
  const { Icon: PenIcon, label: penLabel } = PENS[pen];
  const selectAnnotationPen = (variant: "pen" | "marker") => {
    if (pen !== variant) {
      editor.setPen(variant);
      editor.setColor(variant === "marker" ? "#facc15" : COLORS[0].value);
      editor.setWidth(variant === "marker" ? 24 : 4);
    }
    chooseTool(variant);
  };
  return <div role="toolbar" aria-label="Ink" className={`${annotation ? "" : "absolute bottom-4 left-1/2 z-10 max-w-[calc(100%-1rem)] -translate-x-1/2"} flex items-center gap-0.5 overflow-x-auto rounded-full floating-surface bg-popover/80 px-1.5 py-1 shadow-md backdrop-blur-md`}>
    <Button variant="ghost" size="icon-lg" className={toolButtonClass} aria-label="Undo" title="Undo" disabled={!editor.canUndo || disabled} onClick={editor.undo}><Undo2 /></Button>
    <Button variant="ghost" size="icon-lg" className={toolButtonClass} aria-label="Redo" title="Redo" disabled={!editor.canRedo || disabled} onClick={editor.redo}><Redo2 /></Button>
    {annotation ? <>
      <Button variant="ghost" size="icon-lg" className={toolButtonClass} aria-label="Pen" title="Pen"
        aria-pressed={tool === "pen"} disabled={disabled} onClick={() => selectAnnotationPen("pen")}><PenLine /></Button>
      <Button variant="ghost" size="icon-lg" className={toolButtonClass} aria-label="Highlighter" title="Highlighter"
        aria-pressed={tool === "marker"} disabled={disabled} onClick={() => selectAnnotationPen("marker")}><Highlighter /></Button>
    </> : <Popover.Root open={penMenuOpen} onOpenChange={open => {
      if (open && tool !== pen) chooseTool(pen);
      else setPenMenuOpen(open);
    }}>
      <Popover.Trigger render={<Button variant="ghost" size="icon-lg" className={toolButtonClass} />}
        aria-label={penLabel} title={penLabel} aria-pressed={tool === pen} disabled={disabled}><PenIcon /></Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner side="top" sideOffset={8} className="z-20">
          <Popover.Popup aria-label="Pen variants" className={`${surfaceClass} min-w-32 p-1 outline-none`} data-drawing-popup>
            {(["pen", "pencil", "marker"] as const).map(variant => {
              const { label, Icon } = PENS[variant];
              return <button key={variant} type="button" className={menuRowClass} aria-pressed={pen === variant} onClick={() => {
                editor.setPen(variant);
                chooseTool(variant);
                setPenMenuOpen(false);
              }}>
                <Icon />{label}{pen === variant && <Check aria-hidden="true" className="ml-auto" />}
              </button>;
            })}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>}
    <Popover.Root open={eraserMenuOpen} onOpenChange={open => {
      if (open && tool !== "eraser") chooseTool("eraser");
      else setEraserMenuOpen(open);
    }}>
      <Popover.Trigger render={<Button variant="ghost" size="icon-lg" className={toolButtonClass} />}
        aria-label="Eraser" title="Eraser" aria-pressed={tool === "eraser"} disabled={disabled}><Eraser /></Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner side="top" sideOffset={8} className="z-20">
          <Popover.Popup aria-label="Eraser variants" className={`${surfaceClass} w-max p-1 outline-none`} data-drawing-popup>
            {(["object", "pixel"] as const).map(variant => (
              <button key={variant} type="button" className={menuRowClass} aria-pressed={editor.eraser === variant} onClick={() => {
                editor.setEraser(variant);
                setEraserMenuOpen(false);
              }}>
                {variant === "object" ? "Object eraser" : "Pixel eraser"}
                {editor.eraser === variant && <Check aria-hidden="true" className="ml-auto" />}
              </button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    <Button variant="ghost" size="icon-lg" className={toolButtonClass} aria-label="Lasso" title="Lasso"
      aria-pressed={tool === "lasso"} disabled={disabled} onClick={() => chooseTool("lasso")}><Lasso /></Button>
    <Popover.Root>
      <Popover.Trigger render={<Button variant="ghost" size="icon-lg" className={toolButtonClass} />}
        aria-label="Colour and thickness" title="Colour and thickness" disabled={disabled}>
        <InkDot color={editor.color} diameter={Math.max(5, editor.width * 1.4)} />
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner side="top" sideOffset={8} className="z-20">
          <Popover.Popup className={`${surfaceClass} max-h-(--available-height) max-w-(--available-width) space-y-2 overflow-auto p-3 outline-none`} data-drawing-popup>
            {tool === "eraser" && editor.eraser === "pixel" ? (
              <label className="flex min-w-40 flex-col gap-1 text-sm font-medium">
                Eraser size
                <input type="range" min={4} max={72} value={editor.eraserSize} onChange={e => editor.setEraserSize(e.currentTarget.valueAsNumber)} className="w-full accent-control-accent" />
              </label>
            ) : <InkChoices color={editor.color} width={editor.width} min={2} max={annotation && pen === "marker" ? 48 : 14} onWidth={editor.setWidth} onColor={value => {
              editor.setColor(value);
              if (tool !== pen) chooseTool(pen);
            }} />}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    {annotationActions}
  </div>;
}
