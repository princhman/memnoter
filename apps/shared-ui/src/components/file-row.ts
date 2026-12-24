import { useCallback, useEffect, useRef, type RefObject } from "react";

/** The plain row the Files view is built from. */
export const rowClass = "@container/file-row flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm";
export const rowFocus = "focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring";

/** Highlights the one row under the pointer inside `boundary`. */
export function useFileRowHover(draggingPointer?: RefObject<boolean>) {
  const boundary = useRef<HTMLDivElement>(null);
  const hoveredRow = useRef<HTMLElement | null>(null);
  const clear = useCallback(() => {
    // Clear every row: React may reuse a DOM node while its file changes after a drop.
    boundary.current?.querySelectorAll("[data-file-hovered]").forEach(row => row.removeAttribute("data-file-hovered"));
    hoveredRow.current?.removeAttribute("data-file-hovered");
    hoveredRow.current = null;
  }, []);
  useEffect(() => {
    const updateHover = (event: PointerEvent) => {
      if (event.pointerType === "touch" || draggingPointer?.current) {
        clear();
        return;
      }
      // Pointer capture during a drag keeps event.target on the picked-up row.
      const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-file-hover-row]");
      const next = row && boundary.current?.contains(row) ? row : null;
      if (next === hoveredRow.current) return;
      clear();
      next?.setAttribute("data-file-hovered", "");
      hoveredRow.current = next;
    };
    // Tabbing away should not leave a second row and its actions highlighted.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") clear();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointermove", updateHover, true);
    window.addEventListener("scroll", clear, true);
    window.addEventListener("pointercancel", clear, true);
    window.addEventListener("blur", clear);
    return () => {
      clear();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointermove", updateHover, true);
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("pointercancel", clear, true);
      window.removeEventListener("blur", clear);
    };
  }, [clear, draggingPointer]);
  return { boundary, clear };
}
