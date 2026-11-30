import { Kbd } from "@/components/ui/kbd";
import { formatInterval, GRADES, type Grade } from "@/lib/fsrs";
import { GRADE_STYLES } from "@/lib/review-palette";
import { cn } from "@/lib/utils";

const REVIEW_BUTTON =
  "group relative flex h-12 items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring";

export function ReviewControls({ revealed, preview, now, onReveal, onRate }: {
  revealed: boolean;
  preview?: Record<Grade, number> | null;
  now: number;
  onReveal: () => void;
  onRate: (rating: Grade) => void;
}) {
  return (
    <div className="mt-auto grid w-full shrink-0 grid-cols-2 gap-2 pt-6 pb-2 sm:grid-cols-4">
      {!revealed ? (
        <button
          type="button"
          className={cn(REVIEW_BUTTON, "col-span-full bg-foreground text-background hover:bg-foreground/90")}
          onClick={onReveal}
        >
          Show answer
          <Kbd>Space</Kbd>
        </button>
      ) : (
        GRADES.map(({ rating, label, key }) => (
          <button
            key={rating}
            type="button"
            className={cn(REVIEW_BUTTON, GRADE_STYLES[rating])}
            onClick={() => onRate(rating)}
          >
            {label}
            {preview && (
              <span className="font-normal tabular-nums">
                ({formatInterval(preview[rating] - now)})
              </span>
            )}
            <Kbd>{key}</Kbd>
          </button>
        ))
      )}
    </div>
  );
}
