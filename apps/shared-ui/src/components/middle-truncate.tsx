import { memo, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

// Rows share a scratch canvas. Measuring a name never draws or retains its text.
let context: CanvasRenderingContext2D | null = null;
let segmenter: Intl.Segmenter | undefined;

// Names mounted together are measured together, before paint but after every
// layout effect. Measuring each in its own effect laid out the open note again.
const fits = new Map<Element, () => void>();
const mounted = new Set<Element>();
let observer: ResizeObserver | undefined;

function fitMounted() {
  const elements = [...mounted];
  mounted.clear();
  flushSync(() => { for (const element of elements) fits.get(element)?.(); });
}

function observe(element: Element, fit: () => void) {
  if (!observer) {
    observer = new ResizeObserver(entries => { for (const { target } of entries) fits.get(target)?.(); });
    // A font swap changes a name's width but not its box.
    document.fonts.addEventListener("loadingdone", () => { for (const refit of fits.values()) refit(); });
  }
  fits.set(element, fit);
  if (!mounted.size) queueMicrotask(fitMounted);
  mounted.add(element);
  observer.observe(element);
  return () => { fits.delete(element); mounted.delete(element); observer?.unobserve(element); };
}

/** Preserve both ends of a name as its available width changes. */
export const MiddleTruncate = memo(function MiddleTruncate({ text, title = text }: { text: string; title?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(text);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let previousWidth = -1;
    let previousFull = -1;
    const fit = () => {
      // scrollWidth is the full name's laid-out width (from the ::after copy),
      // rounded like clientWidth, so a name that fits is never cut.
      const width = element.clientWidth;
      const full = element.scrollWidth;
      if (width === previousWidth && full === previousFull) return;
      previousWidth = width;
      previousFull = full;
      if (full <= width) { setVisible(text); return; }
      context ??= document.createElement("canvas").getContext("2d");
      if (!context) return;
      const style = getComputedStyle(element);
      context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      // Canvas ignores letter spacing and font features; scale to the layout.
      const scale = full / (context.measureText(text).width || full);
      // Whole graphemes, so a cut never splits an emoji or an accent from its letter.
      segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const chars = Array.from(segmenter.segment(text), part => part.segment);
      const candidate = (count: number) => chars.slice(0, Math.ceil(count / 2)).join("") + "…" + chars.slice(chars.length - Math.floor(count / 2)).join("");
      let low = 0;
      let high = Math.max(0, chars.length - 1);
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        // CSS rounds the two layout widths independently. Leave a pixel for
        // that rounding so the last character never triggers a second ellipsis.
        if (context.measureText(candidate(mid)).width * scale <= width - 1) low = mid;
        else high = mid - 1;
      }
      setVisible(candidate(low));
    };
    return observe(element, fit);
  }, [text]);
  // The invisible ::after copy keeps the box as wide as the space allows, so it
  // grows back when the window widens instead of hugging the shortened text.
  return (
    <span
      ref={ref}
      title={title}
      aria-label={text}
      data-full={text}
      className="block min-w-0 max-w-full overflow-hidden text-clip! whitespace-nowrap after:invisible after:block after:h-0 after:content-[attr(data-full)]"
    >
      {visible}
    </span>
  );
});
