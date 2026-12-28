import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfTextQuotePart } from "./pending-pdf-quote";

export type Passage = { page: number; start: number; end: number; text: string };

// Pocket TTS can merge single-letter variables or pronounce the TeX delimiters.
// Use English letter names so the model gets words instead of math glyphs.
const letterNames = [
  "ay", "bee", "see", "dee", "ee", "eff", "gee", "aitch", "eye", "jay",
  "kay", "ell", "em", "en", "oh", "pee", "cue", "ar", "ess", "tee",
  "you", "vee", "double you", "ex", "why", "zed",
];

function letterName(letter: string) {
  return letterNames[letter.toLowerCase().charCodeAt(0) - 97];
}

function speakVariables(text: string) {
  // PDF math fonts encode 𝑥 and x as different characters. Fold only math
  // alphabets, never the whole passage (NFKC would turn x² into x2).
  const plain = text.replace(/[\u{1D400}-\u{1D6A3}ℎ]/gu, char => char.normalize("NFKC"));
  const lists = /\$\s*([a-zA-Z](?:\s*,\s*[a-zA-Z])+)(\s*,)?\s*\$|(?<![\p{L}\p{N}_])([a-zA-Z](?:\s*,\s*[a-zA-Z](?![\p{L}\p{N}_]))+)(,\s*$)?/gu;
  const spoken = plain.replace(lists, (match, tex, comma, list, _trailing, offset) => {
    const letters: string[] = (tex ?? list).split(/\s*,\s*/);
    const following = plain.slice(offset + match.length);
    return letters.map(letterName).join(", ") + (comma && /^\s*[\p{L}\p{N}]/u.test(following) ? "," : "");
  });
  const math = /[\u{1D400}-\u{1D6A3}ℎ⇝]|:=/u.test(text);
  const expanded = spoken === plain ? spoken : spoken.replace(/,\s*(?:…|\.{3})(?=\s|\.|$)/gu, ", and so on");
  if (!math) return expanded;
  // Avoid a run of repeated "open parenthesis" for nested terms.
  const grouped = /\([^)]*\(/.test(plain) ? expanded : expanded.replace(
    /\(\s*([a-zA-Z](?:\s+[a-zA-Z])+)\s*\)/g, " open parenthesis, $1, close parenthesis ");
  return grouped
    .replace(/(?<![\p{L}\p{N}_])[b-hj-zB-HJ-Z](?![\p{L}\p{N}_])/gu, letterName)
    .replace(/⇝/g, " reduces to ")
    .replace(/:=/g, " is defined as ")
    .replace(/ +([.,])/g, "$1").replace(/ +/g, " ").trim();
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
      passages.push({ page, start: base + start, end: base + start + part.length, text: speakVariables(spoken) });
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
