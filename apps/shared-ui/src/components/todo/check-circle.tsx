import { cn } from "@/lib/utils";

// The fill lands on the same frame as the click; the tick draws after it.
export function CheckCircle({ checked }: { checked: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4">
      <circle cx="8" cy="8" r="7.25" strokeWidth="1.5"
        className={cn("transition-colors duration-100", checked ? "fill-primary stroke-primary" : "fill-transparent stroke-muted-foreground/60 group-hover/check:stroke-foreground")} />
      <path d="M4.75 8.25 7 10.5 11.25 5.75" fill="none" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" pathLength="1"
        className={cn("stroke-primary-foreground [stroke-dasharray:1] motion-reduce:transition-none",
          checked ? "transition-[stroke-dashoffset] duration-150 ease-out [stroke-dashoffset:0]" : "opacity-0 [stroke-dashoffset:1]")} />
    </svg>
  );
}
