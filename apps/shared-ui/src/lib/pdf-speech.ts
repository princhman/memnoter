import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfTextQuotePart } from "./pending-pdf-quote";

export type Passage = { page: number; start: number; end: number; text: string };

// Pocket TTS can merge single-letter variables or pronounce the TeX delimiters.
// Use explicit English letter names only for lists, leaving ordinary prose alone.
const letterNames = [
  "ay", "bee", "see", "dee", "ee", "eff", "gee", "aitch", "eye", "jay",
  "kay", "ell", "em", "en", "oh", "pee", "cue", "ar", "ess", "tee",
  "you", "vee", "double you", "ex", "why", "zed",
];

function speakVariableLists(text: string) {
  // A typeset PDF usually has no dollar signs, while a source listing keeps them.
  const lists = /\$\s*([a-zA-Z](?:\s*,\s*[a-zA-Z])+)(\s*,)?\s*\$|(?<![\p{L}\p{N}_])([a-zA-Z](?:\s*,\s*[a-zA-Z](?![\p{L}\p{N}_]))+)(,\s*$)?/gu;
  return text.replace(lists, (match, tex, comma, plain, _trailing, offset) => {
    const letters: string[] = (tex ?? plain).split(/\s*,\s*/);
    const names = letters.map(letter => letterNames[letter.toLowerCase().charCodeAt(0) - 97]);
    const following = text.slice(offset + match.length);
    return names.join(", ") + (comma && /^\s*[\p{L}\p{N}]/u.test(following) ? "," : "");
  });
}

// Keep offsets in the original PDF.js text, including BRs. Only normalize the
// spoken copy, so the same offsets work in the text layer after zooming.
export function splitPassages(page: number, text: string, base = 0): Passage[] {
  const passages: Passage[] = [];
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
  const lines = text.replace(/\n/g, (char, index) =>
    /[-,;:]$/.test(text[index - 1]) || !/[A-Z]/.test(text[index + 1]) ? " " : char);
  for (const { segment, index } of sentences.segment(lines)) {
    for (const match of segment.matchAll(/[^\n]{1,240}(?=\s|$)|[^\n]{1,240}/gu)) {
      const part = match[0].trim();
      if (!/[\p{L}\p{N}]/u.test(part)) continue;
      const start = index + match.index + match[0].indexOf(part);
      const spoken = text.slice(start, start + part.length).replace(/(\p{L})-\s*\n(\p{Ll})/gu, "$1$2").replace(/\s+/g, " ");
      passages.push({ page, start: base + start, end: base + start + part.length, text: speakVariableLists(spoken) });
    }
  }
  return passages;
}

export function readingQueue(pdf: PDFDocumentProxy, selection?: PdfTextQuotePart[]) {
  const pages = new Map<number, Promise<Passage[]>>();
  async function load(page: number) {
    const content = await (await pdf.getPage(page)).getTextContent();
    const text = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
    if (!selection?.length) return splitPassages(page, text);
    return selection.filter(part => part.source.page === page).flatMap(part => {
      const pattern = part.text.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      const match = new RegExp(pattern, "u").exec(text);
      return match ? splitPassages(page, match[0], match.index) : splitPassages(page, part.text, -1 - part.text.length);
    });
  }
  const first = selection?.[0]?.source.page ?? 1;
  const last = selection?.[selection.length - 1]?.source.page ?? pdf.numPages;
  return async (page: number, offset: number, direction: 1 | -1, cancelled: () => boolean) => {
    while (page >= first && page <= last && !cancelled()) {
      if (!pages.has(page)) pages.set(page, load(page));
      const parts = await pages.get(page)!;
      const part = direction === 1 ? parts.find(p => p.end > offset) : parts.slice().reverse().find(p => p.start < offset);
      if (part) return part;
      page += direction;
      offset = direction === 1 ? -Infinity : Infinity;
    }
    return null;
  };
}
