import { useEffect, type ReactNode } from "react";
import { cn } from "@/lib/utils";

// Grows in when it appears after the list did, and shrinks away before it is
// removed. Both are CSS transitions, so a change midway simply turns around.
export function Collapse({ entering, leaving, onExited, children }: {
  entering: boolean;
  leaving: boolean;
  onExited: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!leaving) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // A row that already has zero height may never start a transition.
    const timer = window.setTimeout(onExited, reduced ? 0 : 300);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  return (
    <div inert={leaving} data-leaving={leaving || undefined}
      onTransitionEnd={event => {
        if (leaving && event.target === event.currentTarget && event.propertyName === "grid-template-rows") onExited();
      }}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        leaving ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100",
        entering && "starting:grid-rows-[0fr] starting:opacity-0",
      )}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
