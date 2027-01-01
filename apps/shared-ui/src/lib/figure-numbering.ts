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
  // Counted per shown number: numbered sections each start at 1 again, and
  // their figures must not repeat.
  const withinChapter = new Map<string | undefined, number>();
  let total = 0;

  doc.descendants((node, pos) => {
    if (chapters.has(pos)) {
      chapter = chapters.get(pos);
    }
    if (node.type.name !== "image" && node.type.name !== "inlineImage") return;
    const label = chapter === undefined ? undefined : numbers.get(chapter);
    const within = (withinChapter.get(label) ?? 0) + 1;
    result.set(pos, label === undefined ? String(total + 1) : `${label}.${within}`);
    if (typeof node.attrs.caption === "string" && node.attrs.caption.trim()) {
      total++;
      withinChapter.set(label, within);
    }
  });

  cache.set(doc, figures);
  return figures;
}
