import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { enterSlideshowScreen, startSlideshowController, listenSlideshowKeys, paintSlideshowSlide, fitSlideToScreen, observeSlideshowScreen, type PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { ToolButton } from "../ui/tool-button";
export function PresentationShow({ editor, close }: { editor: PptxEditorInstance; close: () => void }) {
  const [controller] = useState(() => startSlideshowController(editor, "current"));
  return controller && createPortal(<Screen editor={editor} controller={controller} close={close} />, document.body);
}
function Screen({ editor, controller, close }: { editor: PptxEditorInstance; controller: NonNullable<ReturnType<typeof startSlideshowController>>; close: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const slide = useRef<HTMLDivElement>(null);
  const state = useSyncExternalStore(useCallback(cb => controller.subscribe(cb), [controller]), () => controller.state);
  const [size, setSize] = useState({ w: 0, h: 0, dpr: 1 });
  useLayoutEffect(() => { if (root.current) return enterSlideshowScreen(root.current, () => controller.exit()); }, [controller]);
  useLayoutEffect(() => listenSlideshowKeys(controller, () => root.current), [controller]);
  useLayoutEffect(() => { if (state.done) close(); }, [state.done, close]);
  useLayoutEffect(() => { if (root.current) return observeSlideshowScreen(root.current, setSize); }, []);
  useLayoutEffect(() => { if (!slide.current || !editor.session) return; const svg = paintSlideshowSlide(document, editor.session, state.index); slide.current.replaceChildren(...(svg ? [svg] : [])); }, [editor, state.index]);
  const snapshot = editor.snapshot();
  const fit = fitSlideToScreen(size.w, size.h, snapshot.slideWidth, snapshot.slideHeight, size.dpr);
  return <div ref={root} role="dialog" aria-modal="true" aria-label="Presentation" className="presentation-show" tabIndex={-1} onClick={() => controller.next()}><div ref={slide} className="presentation-show-slide" style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height, visibility: state.screen === "slide" ? "visible" : "hidden" }} />{state.screen === "end" && <p>End of presentation</p>}<div className="presentation-show-controls" onClick={e => e.stopPropagation()}><ToolButton label="Previous slide" onClick={() => controller.previous()}><ChevronLeft /></ToolButton><ToolButton label="Next slide" onClick={() => controller.next()}><ChevronRight /></ToolButton><ToolButton label="Exit presentation" onClick={() => controller.exit()}><X /></ToolButton></div></div>;
}
