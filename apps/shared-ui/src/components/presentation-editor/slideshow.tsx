import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { enterSlideshowScreen, startSlideshowController, listenSlideshowKeys, paintSlideshowSlide, fitSlideToScreen, observeSlideshowScreen, slideshowLinkUnder, followSlideshowLink, type PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { ChevronDown, ChevronLeft, ChevronRight, X, List, MousePointer2 } from "lucide-react";
import { postNativeEvent } from "@/lib/backend";
import { openPresentationLink } from "@/lib/presentation/links";
import { menuItemClass } from "../ui/surface";
import { Button } from "../ui/button";
import { ToolButton } from "../ui/tool-button";
import { IS_IOS } from "@/lib/platform";
import { formatKeys, matchesShortcut } from "@/lib/shortcuts";

const pointerKey = "l";
const slidesKey = "s";
export function PresentationShow({ editor, from = "current", close }: { editor: PptxEditorInstance; from?: "start" | "current"; close: () => void }) {
  const [controller] = useState(() => startSlideshowController(editor, from));
  return controller && createPortal(<Screen editor={editor} controller={controller} close={close} />, document.body);
}
function Screen({ editor, controller, close }: { editor: PptxEditorInstance; controller: NonNullable<ReturnType<typeof startSlideshowController>>; close: () => void }) {
  const listId = useId();
  const [list, setList] = useState(false);
  const [pointer, setPointer] = useState(false);
  const currentRow = useRef<HTMLButtonElement>(null);
  const laser = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const slide = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const state = useSyncExternalStore(useCallback(cb => controller.subscribe(cb), [controller]), () => controller.state);
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });
  useLayoutEffect(() => {
    if (!root.current) return;
    if (!IS_IOS) return enterSlideshowScreen(root.current, () => controller.exit());
    postNativeEvent("slideshow", { open: true });
    const before = document.activeElement;
    root.current.focus({ preventScroll: true });
    return () => {
      postNativeEvent("slideshow", { open: false });
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [controller]);
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target) ||
          event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (IS_IOS && list && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setList(false);
        return;
      }
      const toggle = matchesShortcut(event, pointerKey) ? setPointer : matchesShortcut(event, slidesKey) ? setList : null;
      if (!toggle) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) toggle(value => !value);
    };
    window.addEventListener("keydown", onKey, true);
    const stopCore = listenSlideshowKeys(controller, () => root.current);
    return () => { window.removeEventListener("keydown", onKey, true); stopCore(); };
  }, [controller, list]);
  useLayoutEffect(() => { if (state.done) close(); }, [state.done, close]);
  useLayoutEffect(() => { if (root.current) return observeSlideshowScreen(root.current, setSize); }, []);
  useLayoutEffect(() => { if (!slide.current || !editor.session) return; const svg = paintSlideshowSlide(document, editor.session, state.index); slide.current.replaceChildren(...(svg ? [svg] : [])); }, [editor, state.index]);
  useLayoutEffect(() => {
    if (list) currentRow.current?.scrollIntoView({ block: "nearest" });
  }, [list, state.index]);
  const snapshot = editor.snapshot();
  const fit = fitSlideToScreen(size.w, size.h, snapshot.slideWidth, snapshot.slideHeight, size.dpr);
  return <div ref={root} role="dialog" aria-modal="true" aria-label="Presentation" className="presentation-show" data-presentation-ios={IS_IOS || undefined} tabIndex={-1} style={{ background: state.screen === "white" ? "white" : "black" }} onPointerDown={event => {
    swiped.current = false;
    if (event.pointerType !== "touch" || !event.isPrimary || pointer || (IS_IOS && list) ||
      (event.target instanceof Element && event.target.closest(".presentation-show-controls, .presentation-show-list"))) return;
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }} onPointerCancel={() => { swipe.current = null; }} onPointerUp={event => {
    const start = swipe.current;
    if (start?.id !== event.pointerId) return;
    swipe.current = null;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(event.clientY - start.y) * 1.5) return;
    swiped.current = true;
    if (dx < 0) controller.next(); else controller.previous();
  }} onPointerLeave={() => { if (laser.current) laser.current.hidden = true; }} onPointerMove={event => {
    if (!laser.current) return;
    laser.current.hidden = event.target instanceof Element && !!event.target.closest(".presentation-show-controls, .presentation-show-list");
    laser.current.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`;
  }} onClick={event => {
    if (swiped.current) { swiped.current = false; return; }
    if (IS_IOS && list) { setList(false); return; }
    if (IS_IOS && pointer) return;
    const href = slideshowLinkUnder(editor.session, state, slide.current, snapshot.slideWidth, snapshot.slideHeight, event.clientX, event.clientY);
    if (href) openPresentationLink(href, target => followSlideshowLink(controller, document, target)); else controller.next();
  }}>
    <div ref={slide} className="presentation-show-slide" style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height, visibility: state.screen === "slide" ? "visible" : "hidden" }} />
    {state.screen === "end" && <p>End of presentation</p>}
    {pointer && state.screen === "slide" && <div ref={laser} hidden className="presentation-laser" />}
    {list && <div id={listId} className="presentation-show-list" onClick={event => event.stopPropagation()}>
      {snapshot.slides.map((slide, index) => <button key={slide.id} type="button"
        ref={index === state.index ? currentRow : undefined}
        className={`${menuItemClass} w-full text-left tabular-nums`}
        aria-current={index === state.index ? "true" : undefined}
        onClick={() => { controller.goTo(index); setList(false); }}>
        Slide {index + 1}{slide.hidden ? " (hidden)" : ""}
      </button>)}
    </div>}
    <div className="presentation-show-controls" onClick={event => event.stopPropagation()}>
      <ToolButton container={root} label="Previous slide" hint={formatKeys("ArrowLeft")} onClick={() => controller.previous()}><ChevronLeft /></ToolButton>
      <ToolButton container={root} label="Next slide" hint={formatKeys("ArrowRight")} onClick={() => controller.next()}><ChevronRight /></ToolButton>
      {IS_IOS ? <Button variant="ghost" size="sm" className="gap-1 px-2 text-xs tabular-nums"
        aria-label={`Slides, ${state.index + 1} of ${snapshot.slides.length}`} aria-expanded={list} aria-controls={list ? listId : undefined}
        onClick={() => setList(!list)}>{state.index + 1} of {snapshot.slides.length}<ChevronDown className="size-3" /></Button>
        : <ToolButton container={root} label="Slides" hint={formatKeys(slidesKey)} pressed={list} onClick={() => setList(!list)}><List /></ToolButton>}
      <ToolButton container={root} label="Pointer" hint={formatKeys(pointerKey)} pressed={pointer} onClick={() => setPointer(!pointer)}><MousePointer2 /></ToolButton>
      <ToolButton container={root} label="Exit presentation" hint={formatKeys("Escape")} onClick={() => controller.exit()}><X /></ToolButton>
    </div>
  </div>;
}
