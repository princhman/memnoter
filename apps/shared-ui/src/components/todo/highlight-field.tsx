import { useEffect, useLayoutEffect, useRef, type ComponentProps, type Ref } from "react";
import { cn } from "@/lib/utils";

// A text field cannot colour part of its value, so a mirror with identical
// metrics draws the text and the field beneath it shows only caret and selection.
// The mirror sizes the box, so a wrapping field is exactly as tall as plain text.
// It draws the placeholder too: the native one sits a pixel off from typed text.
type Props = {
  value: string;
  highlight: { start: number; end: number } | null;
  multiline?: boolean;
  className?: string;
  ref?: Ref<HTMLInputElement | HTMLTextAreaElement>;
} & Omit<ComponentProps<"input"> & ComponentProps<"textarea">, "value" | "ref" | "className">;

export function HighlightField({ value, highlight, multiline = false, className, ref, placeholder, ...props }: Props) {
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const attach = (element: HTMLInputElement | HTMLTextAreaElement | null) => {
    field.current = element;
    if (typeof ref === "function") ref(element);
    else if (ref) ref.current = element;
  };
  const sync = () => {
    if (field.current && mirror.current) mirror.current.scrollLeft = field.current.scrollLeft;
  };
  useLayoutEffect(sync);
  useEffect(() => {
    if (multiline) return;
    // A long line scrolls as the caret moves, after the key or pointer event.
    let frame = 0;
    const follow = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(sync); };
    document.addEventListener("selectionchange", follow);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("selectionchange", follow); };
  }, [multiline]);

  const metrics = cn("m-0 border-0 p-0 [font:inherit] [letter-spacing:inherit]", multiline ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre");
  const fieldClass = cn(metrics, "absolute inset-0 size-full bg-transparent text-transparent caret-foreground outline-none selection:bg-(--selection) selection:text-transparent placeholder:text-transparent");
  return (
    <div className={cn("relative min-w-0", className)}>
      {multiline
        ? <textarea {...props} placeholder={placeholder} ref={attach} rows={1} value={value} className={cn(fieldClass, "resize-none overflow-hidden")} onScroll={sync} />
        : <input {...props} placeholder={placeholder} ref={attach} value={value} autoComplete="off" className={fieldClass} onScroll={sync}
            // WebKit restores the caret after dispatching focus, but leaves the
            // scroll position at the start of the line.
            onFocus={({ currentTarget: input }) => {
              requestAnimationFrame(() => {
                if (document.activeElement !== input || input.selectionStart !== input.value.length) return;
                input.scrollLeft = input.scrollWidth;
                sync();
              });
            }} />}
      <div ref={mirror} aria-hidden="true" className={cn(metrics, "pointer-events-none relative", !multiline && "overflow-hidden")}>
        {highlight
          ? <>{value.slice(0, highlight.start)}<span data-date-phrase className="text-control-accent">{value.slice(highlight.start, highlight.end)}</span>{value.slice(highlight.end)}</>
          : value || <span className="text-muted-foreground">{placeholder}</span>}
        {/* Keeps an empty field one line tall, and room for the caret at the end. */}
        {multiline ? "​" : <span className="inline-block w-0.5">{"​"}</span>}
      </div>
    </div>
  );
}
