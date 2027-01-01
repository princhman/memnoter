import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { IS_IPAD } from "@/lib/platform";

type ZoomAnchor = { page: number; x: number; y: number; clientX: number; clientY: number };
export const clampZoom = (value: number, minimum: number) => Math.max(minimum, Math.min(3, Math.round(value * 1e6) / 1e6));
export const pinchRenderers = new WeakMap<HTMLCanvasElement, (scale: number) => void>();

export function usePdfZoom({ container, content, zoom, minimumZoom = 0.25, fixedGap = 0, enabled, drawing = false, maxWheelStep = Infinity, onZoom, measure }: {
  container: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  zoom: number;
  minimumZoom?: number;
  fixedGap?: number;
  enabled: boolean;
  drawing?: boolean;
  /** Most one wheel event may change the zoom by. */
  maxWheelStep?: number;
  onZoom: (zoom: number) => void;
  measure: () => void;
}) {
  const ipadDrawing = useRef(drawing);
  ipadDrawing.current = drawing;
  const commit = useRef(onZoom);
  commit.current = onZoom;
  const zoomFloor = useRef(minimumZoom);
  zoomFloor.current = minimumZoom;
  const [pinching, setPinching] = useState(false);
  const zoomValue = useRef(zoom);
  zoomValue.current = zoom;
  const previewPages = useRef<{ element: HTMLElement; gapOffset: number }[]>([]);
  const pinchActive = useRef(false);
  const zoomAnchor = useRef<ZoomAnchor | null>(null);
  const finishPinch = useRef<(() => number) | null>(null);
  function anchorAt(clientX?: number, clientY?: number): ZoomAnchor | null {
    const element = container.current;
    if (!element || !content.current) return null;
    const viewport = element.getBoundingClientRect();
    const x = clientX ?? viewport.left + element.clientWidth / 2;
    const y = clientY ?? viewport.top + element.clientHeight / 2;
    const pageElements = Array.from(content.current.children);
    const page = pageElements.findIndex(element => element.getBoundingClientRect().bottom >= y);
    const index = page < 0 ? pageElements.length - 1 : page;
    const bounds = pageElements[index]?.getBoundingClientRect();
    return bounds ? { page: index, x: (x - bounds.left) / bounds.width, y: (y - bounds.top) / bounds.height, clientX: x, clientY: y } : null;
  }
  function clearPreview() {
    for (const { element } of previewPages.current) { element.style.transform = ""; element.style.transformOrigin = ""; element.style.willChange = ""; }
    previewPages.current = [];
    if (content.current) {
      content.current.style.pointerEvents = "";
      content.current.style.overflow = "";
    }
  }
  function restoreZoomAnchor(anchor: ZoomAnchor | null) {
    const element = container.current;
    const page = anchor && content.current?.children[anchor.page];
    if (element && anchor && page) {
      const bounds = page.getBoundingClientRect();
      element.scrollLeft += bounds.left + bounds.width * anchor.x - anchor.clientX;
      element.scrollTop += bounds.top + bounds.height * anchor.y - anchor.clientY;
      measure();
    }
  }
  useLayoutEffect(() => {
    clearPreview();
    restoreZoomAnchor(zoomAnchor.current);
    zoomAnchor.current = null;
  }, [zoom]);
  function changeZoom(next: number) {
    const value = clampZoom(next, zoomFloor.current);
    if (value === zoomValue.current) return;
    clearPreview();
    zoomAnchor.current = anchorAt();
    commit.current(value);
  }
  // Wheel pinch is Chromium's desktop trackpad protocol; WebKit also emits
  // gesture events. Only this viewport cancels browser zoom, never ordinary scroll.
  const captureAnchor = useRef(anchorAt);
  captureAnchor.current = anchorAt;
  useEffect(() => {
    const element = container.current;
    const grid = content.current;
    if (!enabled || !element || !grid) return;
    const viewportHeight = () => element.clientHeight;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previewFrame = 0;
    let preview = zoomValue.current;
    let anchor: ZoomAnchor | null = null;
    let native = false;
    let nativeBase = preview;
    let ignoreWheelUntil = 0;
    let ignoreNativeUntil = 0;
    let suppressNativeGesture = false;
    let panX = 0, panY = 0;
    let touch: { ids: [number, number]; distance: number; base: number; x: number; y: number } | null = null;
    let touchBlocked = false;
    let releaseTouchTargets: (() => void)[] = [];
    const clearTouchTargets = () => { releaseTouchTargets.forEach(release => release()); releaseTouchTargets = []; };
    function finish() {
      if (native) { native = false; ignoreWheelUntil = performance.now() + 250; }
      if (!anchor) return zoomValue.current;
      clearTimeout(timer);
      cancelAnimationFrame(previewFrame); previewFrame = 0;
      pinchActive.current = false;
      if (touch) {
        touch = null; touchBlocked = true;
        ignoreNativeUntil = ignoreWheelUntil = performance.now() + 250;
      }
      preview = Math.max(preview, zoomFloor.current);
      if (preview !== zoomValue.current) {
        zoomAnchor.current = anchor;
        commit.current(preview);
      } else { clearPreview(); restoreZoomAnchor(anchor); }
      anchor = null;
      setPinching(false);
      return preview;
    }
    finishPinch.current = finish;
    const show = (value: number, point: { clientX?: number; clientY?: number }) => {
      if (!anchor) {
        panX = 0; panY = 0;
        anchor = captureAnchor.current(point.clientX, point.clientY);
        if (!anchor) return;
        const selection = window.getSelection();
        if (selection?.anchorNode && grid.contains(selection.anchorNode)) selection.removeAllRanges();
        pinchActive.current = true;
        setPinching(true);
        // Promote only the rendered pages, rather than the entire long document.
        // Cache geometry once; incoming events only update the latest scale.
        const origin = anchor;
        previewPages.current = Array.from(grid.querySelectorAll<HTMLElement>("[data-pdf-page]:has(canvas)"), page => {
          const bounds = page.getBoundingClientRect();
          page.style.transformOrigin = `${origin.clientX - bounds.left}px ${origin.clientY - bounds.top}px`;
          page.style.willChange = "transform";
          return { element: page, gapOffset: (Number(page.dataset.pdfPage) - 1 - origin.page) * fixedGap };
        });
        grid.style.pointerEvents = "none";
        // Transforms can otherwise grow the scrollable overflow and introduce
        // a scrollbar (and a narrower viewport) before the zoom commits.
        if (!touch) grid.style.overflow = "clip";
      }
      preview = clampZoom(value, zoomFloor.current);
      if (!previewFrame) previewFrame = requestAnimationFrame(() => {
        previewFrame = 0;
        const scale = preview / zoomValue.current;
        // Scale page content around the gesture anchor while keeping each gap in CSS pixels.
        for (const { element, gapOffset } of previewPages.current) {
          if (IS_IPAD && gapOffset === 0) {
            const canvas = element.querySelector("canvas");
            if (canvas) pinchRenderers.get(canvas)?.(preview);
          }
          element.style.transform = `translate3d(${panX}px, ${panY + gapOffset * (1 - scale)}px, 0) scale(${scale})`;
        }
      });
      clearTimeout(timer);
      // A pause is not the end of a native gesture. Keep its preview until
      // gestureend; a longer watchdog recovers a lost end event.
      timer = touch ? undefined : setTimeout(finish, native ? 2000 : 240);
    };
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (touch || touchBlocked || native || performance.now() < ignoreWheelUntil) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight() : 1);
      const from = anchor ? preview : zoomValue.current;
      show(Math.max(from - maxWheelStep, Math.min(from + maxWheelStep, from * Math.exp(-delta * 0.01))), event);
    }
    function gesture(event: Event) {
      event.preventDefault();
      if (ipadDrawing.current && element?.querySelector("[data-pdf-pencil-active]")) return;
      if (event.type === "gesturestart") suppressNativeGesture = !!touch || touchBlocked || performance.now() < ignoreNativeUntil;
      if (suppressNativeGesture) { if (event.type === "gestureend") suppressNativeGesture = false; return; }
      if (touch || touchBlocked || performance.now() < ignoreNativeUntil) return;
      if (event.type === "gesturestart") {
        native = true;
        // Continue a leading wheel preview if WebKit sends both protocols.
        nativeBase = anchor ? preview : zoomValue.current;
      }
      if (!native) return;
      const ending = event.type === "gestureend";
      const { scale = ending ? undefined : 1, clientX, clientY } = event as Event & Partial<Pick<MouseEvent, "clientX" | "clientY">> & { scale?: number };
      const validScale = typeof scale === "number" && Number.isFinite(scale) && scale > 0;
      if (!validScale && !ending) return;
      const hasPoint = typeof clientX === "number" && Number.isFinite(clientX) && typeof clientY === "number" && Number.isFinite(clientY);
      if (anchor && hasPoint) {
        panX += clientX - anchor.clientX;
        panY += clientY - anchor.clientY;
        anchor = { ...anchor, clientX, clientY };
      }
      if (validScale) show(nativeBase * scale, hasPoint ? { clientX, clientY } : {});
      if (ending) finish();
    }
    const ownTouch = (contact: Touch) => contact.target instanceof Node && element.contains(contact.target);
    const pencilTouch = (event: TouchEvent) => IS_IPAD && Array.from(event.changedTouches).some(contact => "touchType" in contact && contact.touchType === "stylus");
    const drawingTouch = (event: TouchEvent) => {
      if (!ipadDrawing.current) return false;
      if (pencilTouch(event) || element.querySelector("[data-pdf-pencil-active]")) { event.preventDefault(); return true; }
      return false;
    };
    const beginTouch = (event: TouchEvent) => {
      if (drawingTouch(event)) return;
      if (touchBlocked || event.touches.length < 2) return;
      if (event.touches.length !== 2) {
        if (touch) { event.preventDefault(); finish(); touch = null; touchBlocked = true; }
        return;
      }
      const first = event.touches[0], second = event.touches[1];
      if (touch || !ownTouch(first) || !ownTouch(second)) return;
      const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
      if (!distance) return;
      event.preventDefault();
      clearTimeout(timer); cancelAnimationFrame(previewFrame); previewFrame = 0; clearPreview(); anchor = null; native = false; suppressNativeGesture = true;
      touch = { ids: [first.identifier, second.identifier], distance, base: zoomValue.current,
        x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 };
      show(touch.base, { clientX: touch.x, clientY: touch.y });
      clearTouchTargets();
      // TouchEvents retain their original target. Cancelling a crop removes
      // that overlay, so also track its remaining events on the detached node.
      for (const target of new Set([first.target, second.target])) {
        const forward = (event: Event) => {
          if (!(target instanceof Node) || target.isConnected || !(event instanceof TouchEvent)) return;
          if (event.type === "touchmove") moveTouch(event); else endTouch(event);
        };
        for (const type of ["touchmove", "touchend", "touchcancel"]) target.addEventListener(type, forward, { passive: false });
        releaseTouchTargets.push(() => { for (const type of ["touchmove", "touchend", "touchcancel"]) target.removeEventListener(type, forward); });
      }
    };
    const moveTouch = (event: TouchEvent) => {
      if (drawingTouch(event)) return;
      if (touchBlocked) { event.preventDefault(); return; }
      if (!touch) return;
      event.preventDefault();
      const contacts = Array.from(event.touches);
      const first = contacts.find(contact => contact.identifier === touch?.ids[0]);
      const second = contacts.find(contact => contact.identifier === touch?.ids[1]);
      if (!first || !second || contacts.length !== 2) return;
      const x = (first.clientX + second.clientX) / 2, y = (first.clientY + second.clientY) / 2;
      const value = touch.base * Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) / touch.distance;
      show(value, { clientX: x, clientY: y });
      panX = x - touch.x; panY = y - touch.y;
      if (anchor) anchor = { ...anchor, clientX: x, clientY: y };
    };
    const endTouch = (event: TouchEvent) => {
      if (!touch && !touchBlocked) return;
      event.preventDefault();
      if (event.touches.length >= 2 && event.type !== "touchcancel") return;
      if (event.type === "touchcancel") {
        clearTimeout(timer); cancelAnimationFrame(previewFrame); previewFrame = 0;
        clearPreview(); anchor = null; pinchActive.current = false; setPinching(false);
      } else finish();
      touch = null; touchBlocked = event.touches.length > 0;
      if (!touchBlocked) clearTouchTargets();
      ignoreNativeUntil = ignoreWheelUntil = performance.now() + 250;
    };
    element.addEventListener("touchstart", beginTouch, { capture: true, passive: false });
    element.addEventListener("touchmove", moveTouch, { capture: true, passive: false });
    element.addEventListener("touchend", endTouch, { capture: true, passive: false });
    element.addEventListener("touchcancel", endTouch, { capture: true, passive: false });
    element.addEventListener("wheel", wheel, { passive: false });
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.addEventListener(type, gesture, { passive: false });
    return () => {
      clearTimeout(timer); cancelAnimationFrame(previewFrame); clearTouchTargets(); pinchActive.current = false; finishPinch.current = null; clearPreview();
      element.removeEventListener("touchstart", beginTouch, true);
      element.removeEventListener("touchmove", moveTouch, true);
      element.removeEventListener("touchend", endTouch, true);
      element.removeEventListener("touchcancel", endTouch, true);
      element.removeEventListener("wheel", wheel);
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.removeEventListener(type, gesture);
    };
  }, [enabled, fixedGap, maxWheelStep]);
  return { zoomValue, zoomFloor, zoomAnchor, anchorAt, changeZoom, pinching, pinchActive, finishPinch };
}
