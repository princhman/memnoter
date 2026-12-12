import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { enterSlideshowScreen, startSlideshowController, listenSlideshowKeys, paintSlideshowSlide, fitSlideToScreen, observeSlideshowScreen, slideshowLinkUnder, followSlideshowLink, type PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { ChevronLeft, ChevronRight, X, List, MousePointer2 } from "lucide-react";
import { openPresentationLink } from "@/lib/presentation/links";
import { ToolButton } from "../ui/tool-button";
import { formatKeys, matchesShortcut } from "@/lib/shortcuts";

const pointerKey = "l";
const slidesKey = "s";
export function PresentationShow({ editor, from = "current", close }: { editor: PptxEditorInstance; from?: "start" | "current"; close: () => void }) {
  const [controller] = useState(() => startSlideshowController(editor, from));
  return controller && createPortal(<Screen editor={editor} controller={controller} close={close} />, document.body);
}
function Screen({ editor, controller, close }: { editor: PptxEditorInstance; controller: NonNullable<ReturnType<typeof startSlideshowController>>; close: () => void }) {
  const [list, setList] = useState(false);
  const [pointer, setPointer] = useState(false);
  const laser = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const slide = useRef<HTMLDivElement>(null);
  const state = useSyncExternalStore(useCallback(cb => controller.subscribe(cb), [controller]), () => controller.state);
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });
  useLayoutEffect(() => { if (root.current) return enterSlideshowScreen(root.current, () => controller.exit()); }, [controller]);
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target) ||
          event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const toggle = matchesShortcut(event, pointerKey) ? setPointer : matchesShortcut(event, slidesKey) ? setList : null;
      if (!toggle) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) toggle(value => !value);
    };
    window.addEventListener("keydown", onKey, true);
    const stopCore = listenSlideshowKeys(controller, () => root.current);
    return () => { window.removeEventListener("keydown", onKey, true); stopCore(); };
  }, [controller]);
  useLayoutEffect(() => { if (state.done) close(); }, [state.done, close]);
  useLayoutEffect(() => { if (root.current) return observeSlideshowScreen(root.current, setSize); }, []);
  useLayoutEffect(() => { if (!slide.current || !editor.session) return; const svg = paintSlideshowSlide(document, editor.session, state.index); slide.current.replaceChildren(...(svg ? [svg] : [])); }, [editor, state.index]);
  const snapshot = editor.snapshot();
  const fit = fitSlideToScreen(size.w, size.h, snapshot.slideWidth, snapshot.slideHeight, size.dpr);
  return <div ref={root} role="dialog" aria-modal="true" aria-label="Presentation" className="presentation-show" tabIndex={-1} style={{ background: state.screen === "white" ? "white" : "black" }} onPointerMove={event => { if (laser.current) laser.current.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`; }} onClick={event => {
    const href = slideshowLinkUnder(editor.session, state, slide.current, snapshot.slideWidth, snapshot.slideHeight, event.clientX, event.clientY);
    if (href) openPresentationLink(href, target => followSlideshowLink(controller, document, target)); else controller.next();
  }}><div ref={slide} className="presentation-show-slide" style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height, visibility: state.screen === "slide" ? "visible" : "hidden" }} />{state.screen === "end" && <p>End of presentation</p>}{pointer && state.screen === "slide" && <div ref={laser} className="presentation-laser" />}{list && <div className="presentation-show-list" onClick={event => event.stopPropagation()}>{snapshot.slides.map((slide, index) => <button key={slide.id} type="button" className="block w-full rounded px-3 py-1 text-left text-sm hover:bg-white/15" aria-current={index === state.index ? "true" : undefined} onClick={() => { controller.goTo(index); setList(false); }}>Slide {index + 1}{slide.hidden ? " (hidden)" : ""}</button>)}</div>}<div className="presentation-show-controls" onClick={e => e.stopPropagation()}><ToolButton label="Previous slide" hint={formatKeys("ArrowLeft")} onClick={() => controller.previous()}><ChevronLeft /></ToolButton><ToolButton label="Next slide" hint={formatKeys("ArrowRight")} style={{ background: state.screen === "white" ? "white" : "black" }} onPointerMove={event => { if (laser.current) laser.current.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`; }} onClick={event => {
    const href = slideshowLinkUnder(editor.session, state, slide.current, snapshot.slideWidth, snapshot.slideHeight, event.clientX, event.clientY);
    if (href) openPresentationLink(href, target => followSlideshowLink(controller, document, target)); else controller.next();
  }}><ChevronRight /></ToolButton><ToolButton label="Slides" hint={formatKeys(slidesKey)} pressed={list} onClick={() => setList(!list)}><List /></ToolButton><ToolButton label="Pointer" hint={formatKeys(pointerKey)} pressed={pointer} onClick={() => setPointer(!pointer)}><MousePointer2 /></ToolButton><ToolButton label="Exit presentation" hint={formatKeys("Escape")} onClick={() => controller.exit()}><X /></ToolButton></div></div>;
}
