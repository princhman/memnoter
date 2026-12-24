import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { BookText, Highlighter } from "lucide-react";
import { pdfAnnotationPosition } from "@/components/pdf-annotation-popover";
import { menuRowClass, surfaceClass } from "@/components/ui/surface";
import { cn } from "@/lib/utils";

type Selected = { text: string; bounds: DOMRect };

/**
 * The actions beside a selection in a framed saved page. WebKit sends the app
 * no events from a frame without scripts, so the selection is watched from here.
 */
export function SavedPageSelection({ frame, onReference, onHighlight }: {
  frame: RefObject<HTMLIFrameElement | null>;
  onReference: (text: string) => void;
  onHighlight: (text: string) => void;
}) {
  const [selected, setSelected] = useState<Selected | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** Puts the current selection's actions away until another is made. */
  const dismiss = useRef(() => {});

  useEffect(() => {
    let seen = "", at = "", dismissed = "", shown = false;
    const show = (next: Selected | null) => {
      shown = !!next;
      setSelected(next);
    };
    dismiss.current = () => {
      dismissed = seen;
      show(null);
    };
    const timer = window.setInterval(() => {
      const selection = frame.current?.contentWindow?.getSelection();
      const text = selection?.rangeCount ? selection.toString().trim() : "";
      if (!text) {
        seen = dismissed = "";
        if (shown) show(null);
        return;
      }
      const range = selection!.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const host = frame.current!.getBoundingClientRect();
      const key = `${range.startOffset} ${range.endOffset} ${text}`;
      const place = `${host.left + rect.left} ${host.top + rect.top}`;
      // Shown once the selection holds still, so not in the middle of a drag.
      if (key !== seen) {
        seen = key;
        at = place;
        if (shown) show(null);
      } else if (place !== at) {
        at = place;
        // Scrolled.
        if (shown) dismiss.current();
      } else if (!shown && dismissed !== key && rect.bottom > 0 && rect.top < host.height) {
        show({ text, bounds: new DOMRect(host.left + rect.left, host.top + rect.top, rect.width, rect.height) });
      }
    }, 120);
    return () => window.clearInterval(timer);
  }, [frame]);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!selected || !element) return;
    const { left, top } = pdfAnnotationPosition(element.parentElement, frame.current, element, selected.bounds);
    Object.assign(element.style, { left: `${left}px`, top: `${top}px`, visibility: "visible" });
    // Keys pressed in the frame never reach the app, so bring them here.
    element.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!element.contains(event.target as Node)) dismiss.current();
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss.current();
        frame.current?.contentWindow?.focus();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") {
        event.preventDefault();
        void navigator.clipboard.writeText(selected.text);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keys, true);
    };
  }, [selected, frame]);

  if (!selected) return null;
  const run = (action: (text: string) => void) => () => {
    frame.current?.contentWindow?.getSelection()?.removeAllRanges();
    dismiss.current();
    action(selected.text);
  };
  const button = cn(menuRowClass, "w-auto shrink-0");
  return <div ref={menu} role="group" aria-label="Page text actions" tabIndex={-1}
    className={`${surfaceClass} invisible absolute z-30 flex w-max gap-0.5 p-1 outline-none`}>
    <button type="button" className={button} onPointerDown={event => event.preventDefault()} onClick={run(onReference)}><BookText aria-hidden="true" />Reference</button>
    <button type="button" className={button} onPointerDown={event => event.preventDefault()} onClick={run(onHighlight)}><Highlighter aria-hidden="true" />Highlight</button>
  </div>;
}
