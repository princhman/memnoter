import { CopyPlus, EyeOff, SquarePlus, Trash2 } from "lucide-react";
import { MenuIcon } from "./command-menu";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { EditorContextSurface } from "../editor-context-surface";
import { thumbnailBitmap } from "../../lib/presentation/thumbnail-bitmap";
import { thumbnailQueue } from "../../lib/presentation/thumbnail-queue";
import { usePresentationValue } from "./state";
const railValue = (s: EditorSnapshot) => ({ slides: s.slides.map(slide => ({ id: slide.id, hidden: slide.hidden })), current: s.currentSlide, selected: s.selectedSlides, mode: s.mode });
function Thumbnail({ editor, index, queue }: { editor: PptxEditorInstance; index: number; queue: ReturnType<typeof thumbnailQueue> }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current; if (!element) return;
    let dispose: (() => void) | undefined;
    let visible = false;
    let paintedKey: string | undefined;
    let priority = 0;
    let imageEdge = 256;
    let bitmap: string | undefined;
    let generation = 0;
    let stopped = false;
    const captureJob = {};
    const paintNow = () => {
      if (!visible) return;
      const key = editor.snapshot().slides[index]?.key;
      if (!key || key === paintedKey) return;
      paintedKey = key;
      const previous = dispose;
      const started = performance.now();
      dispose = editor.renderThumbnail(index, element, { managed: true, imageEdge });
      previous?.();
      const svg = element.querySelector('svg');
      const capture = ++generation;
      if (svg && !svg.querySelector('[data-pptx-picture-pending]')) queue.enqueue(captureJob, () => {
        if (!visible || stopped || capture !== generation || svg.parentNode !== element) return;
        return thumbnailBitmap(svg, editor, imageEdge).then(async url => {
          if (stopped || capture !== generation || editor.snapshot().slides[index]?.key !== key) { URL.revokeObjectURL(url); return; }
          const image = new Image(); image.draggable = false; image.src = url; image.alt = '';
          try { await image.decode(); } catch { URL.revokeObjectURL(url); return; }
          if (stopped || capture !== generation || editor.snapshot().slides[index]?.key !== key) { URL.revokeObjectURL(url); return; }
          dispose?.(); dispose = undefined;
          element.replaceChildren(image);
          if (bitmap) URL.revokeObjectURL(bitmap);
          bitmap = url;
        }).catch(() => { /* Keep the authored SVG if rasterization is unavailable. */ });
      }, priority + 20000, 1000);
      const mark = `pptx:thumbnail:${index}`;
      performance.clearMarks(mark);
      performance.mark(mark, { detail: { ms: performance.now() - started, pending: element.querySelectorAll('[data-pptx-picture-pending]').length } });
    };
    const paint = () => {
      if (!visible || editor.snapshot().slides[index]?.key === paintedKey) return;
      const previous = dispose;
      dispose = editor.renderThumbnail(index, element, { managed: true, defer: true, imageEdge });
      previous?.();
      queue.enqueue(element, paintNow, priority);
    };
    const off = editor.subscribe(paint);
    const size = new ResizeObserver(entries => {
      const width = entries[entries.length - 1]?.contentRect.width;
      if (!width) return;
      const next = Math.max(64, Math.min(560, Math.ceil(width * 2)));
      if (next === imageEdge) return;
      imageEdge = next; paintedKey = undefined;
      queue.enqueue(editor, () => editor.warmThumbnailPictures(imageEdge), -1);
      paint();
    });
    size.observe(element);
    const root = element.closest(".presentation-slide-list");
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visible = entry.isIntersecting;
      const bounds = root?.getBoundingClientRect();
      const onScreen = bounds && entry.boundingClientRect.bottom > bounds.top && entry.boundingClientRect.top < bounds.bottom;
      priority = (onScreen ? 0 : 10000) + Math.abs(entry.boundingClientRect.top - (bounds?.top ?? 0));
      if (visible) paint();
      else { queue.cancel(element); queue.cancel(captureJob); if (dispose) { generation++; dispose(); dispose = undefined; paintedKey = undefined; element.replaceChildren(); } }
    }, { root, rootMargin: "90px 0px" });
    observer.observe(element);
    return () => { stopped = true; generation++; queue.cancel(element); queue.cancel(captureJob); off(); size.disconnect(); observer.disconnect(); dispose?.(); if (bitmap) URL.revokeObjectURL(bitmap); };
  }, [editor, index, queue]);
  return <div ref={ref} className="presentation-thumbnail" />;
}
export function SlideRail({ editor, close }: { editor: PptxEditorInstance; close: () => void }) {
  const state = usePresentationValue(editor, railValue);
  const [queue] = useState(thumbnailQueue);
  useEffect(() => { queue.activate(); return () => queue.dispose(); }, [queue]);
  const [context, setContext] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const rail = useRef<HTMLElement>(null);
  const drag = useRef<readonly number[]>([]);
  const [drop, setDrop] = useState<number | null>(null);
  useEffect(() => { if (!context) return; const close = () => setContext(null); window.addEventListener("pointerdown", close); return () => window.removeEventListener("pointerdown", close); }, [context]);
  return <aside ref={rail} className="presentation-rail" aria-label="Slides" style={{ width: localStorage.getItem("presentation-rail-width") ?? "166px" }}>
    <div className="presentation-slide-list" tabIndex={0} onKeyDown={e => {
      const s = editor.snapshot();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); editor.selectSlide(Math.max(0, Math.min(s.slides.length - 1, s.currentSlide + (e.key === "ArrowDown" ? 1 : -1))), e.shiftKey ? "range" : "replace"); }
      else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); editor.exec({ type: "deleteSlides", indices: s.selectedSlides }); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") { e.preventDefault(); editor.exec({ type: "duplicateSlides", indices: s.selectedSlides }); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); editor.exec({ type: e.shiftKey ? "redo" : "undo" }); }
    }}>{state.slides.map((slide, index) => <button type="button" key={slide.id} draggable={state.mode !== "view"} className="presentation-slide" data-selected={state.selected.includes(index)} data-hidden={slide.hidden} data-drop={drop === index} aria-label={`Slide ${index + 1}`} aria-current={state.current === index ? "true" : undefined}
      onClick={e => { editor.selectSlide(index, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "replace"); close(); }}
      onContextMenu={e => { e.preventDefault(); if (!state.selected.includes(index)) editor.selectSlide(index); setQuery(""); setContext({ x: e.clientX, y: e.clientY }); }}
      onDragStart={e => { if (!state.selected.includes(index)) editor.selectSlide(index); drag.current = editor.snapshot().selectedSlides; e.dataTransfer.setData("application/x-memnoter-slides", JSON.stringify(drag.current)); e.dataTransfer.effectAllowed = "move"; }}
      onDragOver={e => { if (!e.dataTransfer.types.includes("application/x-memnoter-slides")) return; e.preventDefault(); setDrop(index); }} onDragLeave={() => setDrop(null)} onDragEnd={() => setDrop(null)}
      onDrop={e => { e.preventDefault(); const indices = drag.current; const to = index - indices.filter(value => value < index).length; editor.exec({ type: "moveSlides", indices, to }); setDrop(null); }}><span className="presentation-slide-number">{index + 1}</span><Thumbnail editor={editor} index={index} queue={queue} /></button>)}</div>
    <div role="separator" aria-label="Resize slide rail" aria-orientation="vertical" className="presentation-rail-resize" onPointerDown={e => { const element = rail.current; if (!element) return; const start = e.clientX; const width = element.clientWidth; e.currentTarget.setPointerCapture(e.pointerId); const move = (event: PointerEvent) => { element.style.width = `${Math.max(120, Math.min(280, width + event.clientX - start))}px`; }; const end = () => { localStorage.setItem("presentation-rail-width", element.style.width); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); }; window.addEventListener("pointermove", move); window.addEventListener("pointerup", end, { once: true }); }} />
    {context && <div onPointerDown={e => e.stopPropagation()}><EditorContextSurface {...context} query={query} setQuery={setQuery} input={input} hasSelection={false} clipboard={() => {}} onKeyDown={e => { if (e.key === "Escape") setContext(null); }}>
      {([["New slide", SquarePlus, () => editor.exec({ type: "addSlide" })], ["Duplicate", CopyPlus, () => editor.exec({ type: "duplicateSlides", indices: editor.snapshot().selectedSlides })], ["Hide slide", EyeOff, () => editor.exec({ type: "setSlidesHidden", indices: editor.snapshot().selectedSlides, hidden: !editor.snapshot().slides[editor.snapshot().currentSlide]?.hidden })], ["Delete", Trash2, () => editor.exec({ type: "deleteSlides", indices: editor.snapshot().selectedSlides })]] as const).map(([label, icon, command]) => label.toLowerCase().includes(query.toLowerCase()) && <button type="button" key={label} className="presentation-context-action" onClick={() => { command(); setContext(null); }}><MenuIcon icon={icon} />{label}</button>)}
    </EditorContextSurface></div>}
  </aside>;
}
