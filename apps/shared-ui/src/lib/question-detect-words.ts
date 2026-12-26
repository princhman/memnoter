// pdf.js text items to the words the question detector reads. Only types come
// from pdf.js, so it runs anywhere.
import type { PDFPageProxy } from "pdfjs-dist";
import type { PageWords, Word, BoldSpan } from "./question-detect.ts";

export type TextItem = { str: string; transform: number[]; width: number; fontName: string };
export type FontStyle = { ascent?: number; descent?: number };
export type Viewport = { width: number; height: number; transform: number[] };

// Relative glyph widths, to place words inside one text item.
const glyphWidth = (c: string) => /[ijl.,;:'!|]/.test(c) ? 0.5 : /[ frt()[\]]/.test(c) ? 0.7 : /[mwMW]/.test(c) ? 1.5 : /[A-Z]/.test(c) ? 1.25 : 1;
const multiply = (a: number[], b: number[]) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

export function pageWords(items: TextItem[], viewport: Viewport, isBold: (fontName: string) => boolean): PageWords {
  const { width: W, height: H } = viewport;
  type Piece = { x0: number; x1: number; y0: number; y1: number; baseline: number; size: number; text: string };
  const pieces: Piece[] = [];
  const bold: BoldSpan[] = [];
  let spaced = true;
  for (const item of items) {
    if (!item.str) continue;
    if (!item.str.trim()) { spaced = true; continue; }
    const [a, b, c, d, x, y] = multiply(viewport.transform, item.transform);
    const size = Math.hypot(c, d);
    if (Math.abs(b) > 0.1 * Math.hypot(a, b)) { spaced = true; continue; } // rotated text
    const y0 = y - 0.8 * size, y1 = y + 0.2 * size;
    const chars = [...item.str];
    const total = chars.reduce((sum, ch) => sum + glyphWidth(ch), 0);
    let at = x, from = x, text = "", first: number | undefined;
    const flush = () => {
      if (!text) return;
      first ??= from;
      const previous = pieces[pieces.length - 1];
      // Items that touch are one word, as long as no space separates them.
      if (!spaced && previous && Math.abs(previous.baseline - y) < 0.5 * size && from - previous.x1 < 0.15 * size && from - previous.x1 > -0.5 * size) {
        previous.text += text;
        previous.x1 = Math.max(previous.x1, at);
        previous.y0 = Math.min(previous.y0, y0);
        previous.y1 = Math.max(previous.y1, y1);
      } else pieces.push({ x0: from, x1: at, y0, y1, baseline: y, size, text });
      spaced = false;
      text = "";
    };
    for (const ch of chars) {
      const advance = item.width * glyphWidth(ch) / total;
      if (/\s/.test(ch)) { flush(); spaced = true; }
      else {
        if (!text) from = at;
        text += ch;
      }
      at += advance;
    }
    flush();
    if (first !== undefined && isBold(item.fontName)) bold.push([first / W, y0 / H, y1 / H]);
  }
  const words: Word[] = [];
  for (const piece of pieces) {
    const word: Word = [piece.x0 / W, piece.y0 / H, piece.x1 / W, piece.y1 / H, piece.text];
    if (word[0] < 0 || word[0] >= 1 || word[1] < 0 || word[1] >= 1 || word[3] - word[1] >= 0.08) continue;
    if (word[0] > 0.87 && /^(Do|not|write|outside|the|box)$/.test(piece.text)) continue;
    words.push(word);
  }
  return { words, bold };
}

export async function readPageWords(page: PDFPageProxy): Promise<PageWords> {
  // The operator list loads the fonts, whose names tell which text is bold.
  await page.getOperatorList();
  const content = await page.getTextContent();
  const isBold = (name: string) => {
    if (!page.commonObjs.has(name)) return false;
    const font = page.commonObjs.get(name) as { name?: string; bold?: boolean; black?: boolean } | null;
    return !!font && (!!font.bold || !!font.black || /Bold|BX|Black|Semibold/.test(font.name ?? ""));
  };
  return pageWords(content.items.filter(item => "str" in item) as TextItem[], page.getViewport({ scale: 1 }), isBold);
}
