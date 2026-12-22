import * as Y from "yjs";
import { call } from "./backend";
import { dueCountsKey, type CardCounts } from "./card-sync";
import { applySavedContent, readNoteContent } from "./content";
import { isNoteFromNewerVersion, noteSchema } from "./editor-schema";
import { headingNumbers } from "./heading-numbering";
import { outline } from "./outline";
import { orderedNoteJSON } from "./section-order";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";

export type ReviewHeading = { id: string | null; path: string[]; number?: string };

async function reviewHeadings(moduleId: string): Promise<ReviewHeading[]> {
  const doc = new Y.Doc();
  try {
    applySavedContent(doc, await readNoteContent(moduleId));
    if (isNoteFromNewerVersion(doc) || doc.store.pendingStructs || doc.store.pendingDs) return [];
    const note = noteSchema().nodeFromJSON(orderedNoteJSON(doc));
    const numbers = headingNumbers(note);
    return outline(note).map(heading => ({
      id: heading.id,
      path: [...heading.ancestors.map(item => item.title), heading.title],
      number: numbers.get(heading.pos),
    }));
  } finally {
    doc.destroy();
  }
}

export async function currentSection(moduleId: string, headingId: string, path: string[]) {
  // Heading IDs follow a rename. Identical paths share their cards, including
  // when only one of the headings with that path is renamed.
  const headings = await reviewHeadings(moduleId);
  const key = JSON.stringify(path);
  if (headings.some(heading => JSON.stringify(heading.path) === key)) return path;
  return headings.find(heading => heading.id === headingId)?.path ?? path;
}

type SectionRow = { path: string[]; practice: number; laterNew: number; laterLearning: number; laterReview: number } & CardCounts;

export function reviewSectionsQuery(moduleId: string, cutoff: number | null) {
  return queryOptions({
    queryKey: [...dueCountsKey, "review-sections", moduleId, cutoff],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const [rows, headings] = await Promise.all([
        call<SectionRow[]>("review_sections", { moduleId, now: Date.now(), createdAtCutoff: cutoff }),
        reviewHeadings(moduleId).catch(() => []),
      ]);
      const remaining = new Map(rows.map(row => [JSON.stringify(row.path), row]));
      const ordered = [];
      for (const heading of headings) {
        const key = JSON.stringify(heading.path);
        const row = remaining.get(key);
        if (!row) continue;
        remaining.delete(key);
        ordered.push({ ...row, ...heading });
      }
      // An imported or temporarily unavailable note can still have saved cards.
      return [...ordered, ...[...remaining.values()].map(row => ({ ...row, id: null, number: undefined }))]
        .map(({ laterNew, laterLearning, laterReview, ...row }) => ({
          ...row,
          laterToday: { new: laterNew, learning: laterLearning, review: laterReview },
        }));
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
}
