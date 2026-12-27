import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { autoUpdate, computePosition, flip, hide, offset, shift } from "@floating-ui/dom";
import { createPortal } from "react-dom";

// Use the resize wrapper so the controls share the image's size and scrolling.
export function ImageControlsLayer({ anchor, children }: {
  anchor: HTMLElement | null;
  children: ReactNode;
}) {
  const controls = <span className="note-image-controls" aria-label="Image controls" contentEditable={false}
    onPointerDown={event => event.stopPropagation()}
    onMouseDown={event => {
      // Toolbar buttons keep the node selected and the native keyboard closed.
      // Description inputs still need ordinary focus and text selection.
      if (!(event.target instanceof Element) || !event.target.closest("input, textarea")) event.preventDefault();
      event.stopPropagation();
    }}>
    {children}
  </span>;
  return anchor ? createPortal(controls, anchor) : controls;
}

// Keep the fields next to the ellipsis without clipping them to a narrow
// image, table cell or scroll pane. The inputs still save on blur.
export function ImageDescriptionPanel({ anchor, children }: {
  anchor: HTMLElement | null;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const button = anchor?.querySelector(".note-image-menu-button");
    const element = panel.current;
    if (!button || !element) return;
    let active = true;
    const stop = autoUpdate(button, element, () => {
      void computePosition(button, element, {
        strategy: "fixed", placement: "bottom-end",
        middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8, crossAxis: true }), hide()],
      }).then(({ x, y, middlewareData }) => {
        if (!active) return;
        Object.assign(element.style, {
          left: `${x}px`, top: `${y}px`, visibility: middlewareData.hide?.referenceHidden ? "hidden" : "visible",
        });
      });
    });
    return () => { active = false; stop(); };
  }, [anchor]);
  return createPortal(<div ref={panel} className="note-image-description floating-surface">{children}</div>, document.body);
}

// Pointer capture gives mouse, touch and pen a single end to the gesture.
// Preview in the DOM only. A cancelled resize must leave the saved size alone.
export function ImageResizeHandles({ anchor, image, availableWidth, onCommit }: {
  anchor: HTMLElement;
  image: HTMLImageElement;
  availableWidth: () => number;
  onCommit: (width: number, height: number) => void;
}) {
  const cancel = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancel.current?.(), [anchor, image]);
  const start = (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.stopPropagation();
    event.preventDefault();
    if (!event.isPrimary || event.button !== 0 || cancel.current) return;
    const handle = event.currentTarget;
    const { pointerId, clientX } = event;
    const direction = handle.dataset.resizeHandle?.endsWith("left") ? -1 : 1;
    const startWidth = image.offsetWidth, startHeight = image.offsetHeight;
    if (!startWidth || !startHeight) return;
    const ratio = startWidth / startHeight;
    const minimum = Math.min(startWidth, Math.max(48, 48 * ratio));
    const original = image.style.width;
    let preview = original;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId || image.style.width !== preview) return;
      if (preview === original && e.pointerType === "touch" && Math.abs(e.clientX - clientX) < 4) return;
      const width = startWidth + (e.clientX - clientX) * direction;
      image.style.width = `${Math.min(availableWidth() || Infinity, Math.max(minimum, width))}px`;
      preview = image.style.width;
    };
    const finish = (commit: boolean) => {
      cancel.current = null;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", interrupted);
      handle.removeEventListener("lostpointercapture", interrupted);
      window.removeEventListener("blur", abort);
      window.removeEventListener("keydown", key, true);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      if (image.style.width !== preview) return;
      const width = image.offsetWidth, height = image.offsetHeight;
      image.style.width = original;
      if (commit && width && height && width !== startWidth) onCommit(width, height);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      move(e);
      finish(true);
    };
    const abort = () => finish(false);
    const interrupted = (e: PointerEvent) => { if (e.pointerId === pointerId) abort(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      abort();
    };
    handle.setPointerCapture(pointerId);
    cancel.current = abort;
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", interrupted);
    handle.addEventListener("lostpointercapture", interrupted);
    window.addEventListener("blur", abort);
    window.addEventListener("keydown", key, true);
  };
  return createPortal(["top-left", "top-right", "bottom-left", "bottom-right"].map(corner =>
    <span key={corner} data-resize-handle={corner} onPointerDown={start} />
  ), anchor);
}
