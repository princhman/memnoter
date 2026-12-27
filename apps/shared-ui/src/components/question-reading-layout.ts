import { cn } from "@/lib/utils";
import type { WorksheetCrop, WorksheetRevision } from "@/lib/worksheets";

export const questionReadingWidth = "mx-auto w-full max-w-(--page-width)";
export const questionCropClass = "question-sheet-image block h-auto max-w-full";
export const questionHeadingClass = "relative flex min-h-7 min-w-0 items-start gap-1 rounded-sm";
export const questionPartCountClass = "bank-part-count ml-2 flex h-7 shrink-0 items-center self-center rounded-sm text-sm text-muted-foreground hover:bg-(--ghost-hover) focus-visible:bg-(--ghost-hover)";
export const ownPartLabel = (label: string) => `(${label.replace(/^\((.*)\)$/, "$1")})`;

export function questionReadingLayout(depth: number, folded: boolean, hasContent: boolean, reordering = false) {
  const part = depth > 0;
  const sheet = !reordering && !folded && hasContent;
  return {
    marginLeft: reordering ? depth * 28 : undefined,
    partClass: cn("group/part", sheet && "question-sheet-row", part && reordering && "mt-1", part && folded && "question-part-folded"),
    labelClass: cn("min-w-0 text-left font-semibold tabular-nums [overflow-wrap:anywhere]", part
      ? "text-xs leading-7 text-muted-foreground"
      : "text-sm leading-7 text-foreground"),
    contentClass: cn("question-reading-content min-w-0", sheet ? "question-sheet-body" : "hidden"),
  };
}

// Manually selected regions can overlap at the seam. Suppress a shallow,
// mostly shared top edge in reading mode while keeping the saved PNG intact.
export function questionCropSeams(revision: WorksheetRevision, outline: readonly { id: string; depth: number }[], folded: (id: string) => boolean) {
  const seams = new Map<string, string>();
  let previous: WorksheetCrop | undefined;
  let foldedDepth = Infinity;
  for (const part of outline) {
    if (part.depth > foldedDepth) continue;
    foldedDepth = folded(part.id) ? part.depth : Infinity;
    if (foldedDepth !== Infinity) { previous = undefined; continue; }
    for (const id of revision.parts[part.id].cropIds) {
      const crop = revision.crops[id];
      if (crop && previous && previous.partId !== crop.partId && previous.sourcePdfFileId === crop.sourcePdfFileId &&
        previous.pageIndex === crop.pageIndex && previous.rotation === crop.rotation) {
        const [x, y, width, height] = crop.rect;
        const [priorX, priorY, priorWidth, priorHeight] = previous.rect;
        const overlap = priorY + priorHeight - y;
        const sharedWidth = Math.min(x + width, priorX + priorWidth) - Math.max(x, priorX);
        if (priorY < y && overlap > 0 && overlap <= Math.min(0.01, height / 4) && sharedWidth >= width * 0.75) {
          const [pixelsWide, pixelsHigh] = crop.pixelSize;
          // Round up to a whole image pixel. Percent margins track the crop's rendered width.
          const pixels = Math.ceil(overlap / height * pixelsHigh);
          seams.set(id, `${-100 * pixels / pixelsWide}%`);
        }
      }
      previous = crop;
    }
  }
  return seams;
}
