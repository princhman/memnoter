import type { Node } from "@tiptap/pm/model";
import { headingNumbers } from "./heading-numbering";
import { outline } from "./outline";

// Indexed by whether the whole note is numbered.
const caches = [new WeakMap<Node, Map<number, string>>(), new WeakMap<Node, Map<number, string>>()];

export function figureNumbers(doc: Node, wholeNote: boolean) {
  const cache = caches[Number(wholeNote)];
  let figures = cache.get(doc);
  if (figures) return figures;
  const numbers = headingNumbers(doc, wholeNote);
  // A figure's chapter is the nearest heading numbered without a dot. Outside
  // numbered headings, figures keep the note's running count.
  const chapters = new Map(outline(doc).map(heading => [heading.pos, numbers.has(heading.pos)
    ? [...heading.ancestors, heading].reverse().find(item => numbers.get(item.pos)?.includes(".") === false)?.pos
    : undefined]));
  const result = figures = new Map<number, string>();
  let chapter: number | undefined;
  let withinChapter = 0;
  let total = 0;

  doc.descendants((node, pos) => {
    if (chapters.has(pos)) {
      const next = chapters.get(pos);
      if (next !== chapter) withinChapter = 0;
      chapter = next;
    }
    if (node.type.name !== "image" && node.type.name !== "inlineImage") return;
    result.set(pos, chapter === undefined ? String(total + 1) : `${numbers.get(chapter)}.${withinChapter + 1}`);
    if (typeof node.attrs.caption === "string" && node.attrs.caption.trim()) {
      total++;
      withinChapter++;
    }
  });

  cache.set(doc, figures);
  return figures;
}
