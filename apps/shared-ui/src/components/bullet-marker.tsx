import type { BulletStyle } from "@/lib/bullet-style";

const solid = "size-1.5 rounded-full bg-current";
const hollow = "size-1.5 rounded-full border border-current"; // lint-allow: surface-outline, a glyph not a card
const square = "size-1.5 bg-current";
const SHAPES: Record<BulletStyle, string[]> = {
  mixed: [solid, hollow, square], solid: [solid], hollow: [hollow], square: [square], dash: ["h-px w-2 bg-current"],
};

/** A menu preview drawn in shapes, so every platform's font shows the same sizes. */
export function BulletMarker({ style }: { style: BulletStyle }) {
  return <span aria-hidden="true" className="flex w-7 shrink-0 items-center justify-center gap-1">
    {SHAPES[style].map(shape => <span key={shape} className={shape} />)}
  </span>;
}
