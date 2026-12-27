import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { thumbnailBitmap } from "../../lib/presentation/thumbnail-bitmap";
import { thumbnailQueue } from "../../lib/presentation/thumbnail-queue";
import { usePresentationValue } from "./state";
import { IS_IOS } from "@/lib/platform";
import { SlideActions } from "./rail-context-menu";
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
      svg?.setAttribute('preserveAspectRatio', 'xMidYMid meet');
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
const railWidth = (width: number) => Math.max(120, Math.min(280, Math.round(width)));

export function SlideRail({ editor, id, open, close }: { editor: PptxEditorInstance; id: string; open: boolean; close: () => void }) {
  const state = usePresentationValue(editor, railValue);
  const [queue] = useState(thumbnailQueue);
  useEffect(() => { queue.activate(); return () => queue.dispose(); }, [queue]);
  const rail = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const currentId = state.slides[state.current]?.id;
  useLayoutEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!list || !current) return;
    // Keep keyboard focus on the slide that Enter or Space would activate.
    if (list.contains(document.activeElement) && document.activeElement?.matches(":focus-visible")) {
      current.focus({ preventScroll: true });
    }
    const viewport = list.getBoundingClientRect();
    const bounds = current.getBoundingClientRect();
    if (bounds.top < viewport.top) list.scrollTop += bounds.top - viewport.top - 4;
    else if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom + 4;
  }, [state.current, currentId, open]);
  const [width, setWidth] = useState(() => railWidth(parseFloat(localStorage.getItem("presentation-rail-width") ?? "") || 166));
  const resize = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const commitWidth = (next: number) => {
    const pixels = railWidth(next);
    if (rail.current) rail.current.style.width = `${pixels}px`;
    setWidth(pixels);
    localStorage.setItem("presentation-rail-width", `${pixels}px`);
  };
  const drag = useRef<readonly number[]>([]);
  const [drop, setDrop] = useState<number | null>(null);
  return <aside id={id} ref={rail} className="presentation-rail" aria-label="Slides" style={{ width }}>
    {IS_IOS && state.mode !== "view" && <div className="presentation-slide-actions"><SlideActions editor={editor} list={listRef} /></div>}
    <div ref={listRef} className="presentation-slide-list" tabIndex={0} onKeyDown={e => {
      const s = editor.snapshot();
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); editor.selectSlide(Math.max(0, Math.min(s.slides.length - 1, s.currentSlide + (e.key === "ArrowDown" ? 1 : -1))), e.shiftKey ? "range" : "replace"); }
    }}>{state.slides.map((slide, index) => <button type="button" key={slide.id} draggable={state.mode !== "view"} className="presentation-slide" data-selected={state.selected.includes(index)} data-hidden={slide.hidden} data-drop={drop === index} aria-label={`Slide ${index + 1}`} aria-description={slide.hidden ? "Hidden from presentation" : undefined} aria-current={state.current === index ? "true" : undefined}
      onClick={e => { editor.selectSlide(index, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "replace"); close(); }}
      onDragStart={e => { if (!state.selected.includes(index)) editor.selectSlide(index); drag.current = editor.snapshot().selectedSlides; e.dataTransfer.setData("application/x-memnoter-slides", JSON.stringify(drag.current)); e.dataTransfer.effectAllowed = "move"; }}
      onDragOver={e => { if (!e.dataTransfer.types.includes("application/x-memnoter-slides")) return; e.preventDefault(); setDrop(index); }} onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrop(null); }} onDragEnd={() => setDrop(null)}
      onDrop={e => { e.preventDefault(); const indices = drag.current; const to = index - indices.filter(value => value < index).length; editor.exec({ type: "moveSlides", indices, to }); setDrop(null); }}><span className="presentation-slide-number">{index + 1}</span><Thumbnail editor={editor} index={index} queue={queue} /></button>)}</div>
    <div role="separator" aria-label="Resize slide rail" aria-orientation="vertical" tabIndex={0}
      aria-valuenow={width} aria-valuemin={120} aria-valuemax={280} className="presentation-rail-resize"
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        commitWidth(width + (event.key === "ArrowLeft" ? -20 : 20));
      }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || resize.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        resize.current = { pointer: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={event => {
        const start = resize.current;
        if (start?.pointer !== event.pointerId || !rail.current) return;
        rail.current.style.width = `${railWidth(start.width + event.clientX - start.x)}px`;
      }}
      onPointerUp={event => {
        const start = resize.current;
        if (start?.pointer !== event.pointerId) return;
        resize.current = null;
        commitWidth(start.width + event.clientX - start.x);
      }}
      onLostPointerCapture={event => {
        if (resize.current?.pointer !== event.pointerId) return;
        resize.current = null;
        if (rail.current) rail.current.style.width = `${width}px`;
      }} />
  </aside>;
}
