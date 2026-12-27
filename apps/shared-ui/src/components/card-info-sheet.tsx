import { useRef } from "react";
import { CardDetails } from "@/components/cards/card-preview";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { StoredCard } from "@/lib/fsrs";

// Schedule and history only: the answer may not have been shown yet.
export function CardInfoSheet({ card, now, onClose }: { card: StoredCard; now: number; onClose: () => void }) {
  const source = [card.moduleName || "Untitled module", ...card.section.slice(-2)].join(" / ");
  const body = useRef<HTMLDivElement>(null);
  return <Sheet open onOpenChange={open => { if (!open) onClose(); }}>
    {/* The card stays readable beside the panel. */}
    <SheetContent initialFocus={body} className="gap-0 data-[side=right]:w-80 data-[side=right]:border-l-0" overlayClassName="bg-transparent supports-backdrop-filter:backdrop-blur-none">
      <SheetHeader className="pr-12">
        <SheetTitle>Card info</SheetTitle>
      </SheetHeader>
      <div ref={body} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 outline-none">
        <p className="text-xs leading-relaxed text-muted-foreground">{source}</p>
        <CardDetails card={card} now={now} />
      </div>
    </SheetContent>
  </Sheet>;
}
