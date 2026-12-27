import type { PDFPageProxy } from "pdfjs-dist";
import { extractSliceText, type LayoutRun, type PageLayout, type PageSelectionSlice } from "textglide";
import { BIG_OPERATORS, BRACKET_PIECES, CLOSERS, COMPARISONS, decodeMathGlyph, findLast, lastOf, MATH_FONT, OPENERS, OPERATOR_NAMES, RELATIONS, TEX_TEXT_FONT } from "./pdf-math-symbols.ts";
import { mathTex, type MathAtom, type MathRule } from "./pdf-math-tex.ts";

type TextItem = { str: string; transform: number[]; width: number; fontName: string };
type Shape = { x1: number; x2: number; top: number; bottom: number };
/** What a page draws besides its text: font names, lines, and other shapes. */
export type PdfMathInk = { items: readonly TextItem[]; fonts: ReadonlyMap<string, string>; rules: MathRule[]; shapes: Shape[]; view: number[];
  /** pdf.js leaves out glyphs whose raw code is a whitespace character, such as ⊙ in old fonts. */
  lossy: boolean };

type Atom = MathAtom & { item: number; from: number; to: number };
type Kind = "math" | "digit" | "open" | "close" | "relation" | "punctuation" | "word" | "name";
type Token = { atoms: Atom[]; kind: Kind; text: string; x1: number; x2: number; base: number; size: number };
type Line = { tokens: Token[]; x1: number; x2: number; base: number; size: number; block: number };
export type PdfFormula = { atoms: Atom[]; rules: MathRule[]; display: boolean; number: Atom[]; base: number; lossy?: boolean };
export type PdfQuoteSegment = string | { tex: string; display: boolean };

// Fonts for maths also draw list bullets and footnote marks.
const NOT_MATH = /^[•∙\u00B7∗†‡§¶©®]$/; // lint-allow: middle-dot

/** Read the drawn lines and font names. This asks pdf.js for the page's drawing list, so do it once a page is selected. */
export async function readPdfMathInk(page: PDFPageProxy, textItems: readonly unknown[], ops: typeof import("pdfjs-dist").OPS): Promise<PdfMathInk> {
  const items = textItems.filter((item): item is TextItem => typeof (item as TextItem).str === "string");
  const list = await page.getOperatorList();
  const fonts = new Map<string, string>();
  for (const { fontName } of items) {
    if (fonts.has(fontName)) continue;
    let name = "";
    try { name = (page.commonObjs.get(fontName) as { name?: string }).name ?? ""; } catch { /* A font without data is never a maths font. */ }
    fonts.set(fontName, name.replace(/^[A-Z]{6}\+/, ""));
  }
  const rules: MathRule[] = [], shapes: Shape[] = [];
  const times = (a: number[], b: number[]) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  const everywhere = { x1: -Infinity, x2: Infinity, top: Infinity, bottom: -Infinity };
  let matrix = [1, 0, 0, 1, 0, 0], clip: Shape = everywhere;
  const saved: { matrix: number[]; clip: Shape }[] = [];
  const painted = new Set<number>([ops.stroke, ops.fill, ops.eoFill, ops.fillStroke, ops.eoFillStroke, ops.closeStroke, ops.closeFillStroke, ops.closeEOFillStroke]);
  let font = "", lossy = false;
  list.fnArray.forEach((operation, index) => {
    const args = list.argsArray[index];
    if (operation === ops.setFont) font = fonts.get(args[0]) ?? "";
    else if (operation === ops.showText) lossy ||= MATH_FONT.test(font) && (args[0] as { unicode?: string }[]).some(glyph => /^[\t-\r]$/.test(glyph?.unicode ?? ""));
    else if (operation === ops.save) saved.push({ matrix, clip });
    else if (operation === ops.restore || operation === ops.paintFormXObjectEnd) ({ matrix, clip } = saved.pop() ?? { matrix, clip });
    else if (operation === ops.transform) matrix = times(matrix, args);
    else if (operation === ops.paintFormXObjectBegin) { saved.push({ matrix, clip }); if (args[0]) matrix = times(matrix, args[0]); }
    else if (operation === ops.constructPath || operation === ops.paintSolidColorImageMask) {
      // Old Ghostscript files draw each bar as a stretched one-pixel mask.
      const mask = operation === ops.paintSolidColorImageMask;
      const box = mask ? [0, 0, 1, 1] : args[2] as ArrayLike<number> | null;
      if (!box) return;
      const xs = [box[0], box[2]].flatMap(x => [box[1], box[3]].map(y => matrix[0] * x + matrix[2] * y + matrix[4]));
      const ys = [box[0], box[2]].flatMap(x => [box[1], box[3]].map(y => matrix[1] * x + matrix[3] * y + matrix[5]));
      const shape = { x1: Math.max(clip.x1, Math.min(...xs)), x2: Math.min(clip.x2, Math.max(...xs)), top: Math.min(clip.top, Math.max(...ys)), bottom: Math.max(clip.bottom, Math.min(...ys)) };
      if (!mask && !painted.has(args[0])) {
        // A path that only clips limits what the next ones can show.
        if (list.fnArray[index - 1] === ops.clip || list.fnArray[index - 1] === ops.eoClip) clip = shape;
        return;
      }
      if (shape.x2 < shape.x1 || shape.top < shape.bottom) return;
      const across = shape.x2 - shape.x1, tall = shape.top - shape.bottom;
      if (tall < 1.5 && across > tall * 3 && across > 1.5) rules.push({ x1: shape.x1, x2: shape.x2, y: (shape.top + shape.bottom) / 2 });
      else if (across > .2 || tall > .2) shapes.push(shape);
    }
  });
  return { items, fonts, rules, shapes, view: page.view, lossy };
}

const middle = (box: { x1: number; x2: number }) => (box.x1 + box.x2) / 2;
const box = (atoms: readonly Atom[]) => ({ x1: Math.min(...atoms.map(atom => atom.x1)), x2: Math.max(...atoms.map(atom => atom.x2)),
  top: Math.max(...atoms.map(atom => atom.top)), bottom: Math.min(...atoms.map(atom => atom.bottom)) });

/** Rough advance widths, to place the characters of an item whose total width is known. */
function advance(char: string) {
  if (/[\s,.;:'|∣iljI!′[\]]/.test(char)) return .29;
  if (/[()ftr]/.test(char)) return .39;
  if (/[mwMW=+−<>±×≤≥∈→≈∼≡]/.test(char)) return .78;
  return /[A-Z]/.test(char) ? .72 : .5;
}

function readAtoms(layout: PageLayout, ink: PdfMathInk): Atom[] {
  const hanging = new Map(layout.runs.filter(run => run.hanging).map(run => [run.itemIndex, run]));
  const [left, bottom, right, top] = ink.view;
  const atoms: Atom[] = [];
  ink.items.forEach((item, index) => {
    const [a, b, c, d, x, y] = item.transform;
    if (!item.str.replace(/ /g, "") || Math.abs(b) > .01 || Math.abs(c) > .01 || a <= 0) return;
    const size = Math.abs(d), font = ink.fonts.get(item.fontName) ?? "";
    const glyphs: { char: string; from: number; to: number }[] = [];
    for (let from = 0; from < item.str.length;) {
      let to = from + String.fromCodePoint(item.str.codePointAt(from)!).length;
      const source = item.str.slice(from, to);
      // U+FFFD has no TeX, so a formula with an unknown glyph stays text.
      const char = source.trim() || source.charCodeAt(0) < 0x20 ? decodeMathGlyph(source, font) ?? "\uFFFD" : source;
      // Latin Modern numbers its bracket sizes with variation selectors.
      while (/[︀-️]/.test(item.str[to] ?? "")) to++;
      glyphs.push({ char, from, to });
      from = to;
    }
    const sum = glyphs.reduce((total, glyph) => total + advance(glyph.char), 0);
    const run = hanging.get(index);
    let at = x;
    for (const glyph of glyphs) {
      const step = item.width ? item.width * advance(glyph.char) / sum : size * .8;
      const place = { x1: at, x2: at + step };
      at += step;
      if (!glyph.char.trim()) continue;
      let vertical = { top: y + size * .7, bottom: y - size * .2, base: y };
      if (run) {
        const upper = top - run.rect.y * (top - bottom), lower = upper - run.rect.height * (top - bottom);
        vertical = { top: upper, bottom: lower, base: (upper + lower) / 2 - size * .25 };
        if (!item.width) { place.x1 = left + run.rect.x * (right - left); place.x2 = place.x1 + run.rect.width * (right - left); }
      } else {
        // KaTeX draws its larger delimiters and sums around the baseline.
        const level = Number(/_Size([1-4])/.exec(font)?.[1] ?? 0);
        const reach = level && (BIG_OPERATORS.has(glyph.char) ? [.55, .85][level - 1] ?? .85 : [.6, .9, 1.2, 1.5][level - 1]);
        if (reach) vertical = { ...vertical, top: y + size * (.25 + reach), bottom: y + size * (.25 - reach) };
      }
      atoms.push({ ...glyph, ...place, ...vertical, size, font, item: index });
    }
  });
  return atoms;
}

function readTokens(atoms: readonly Atom[]): Token[] {
  const tokens: Token[] = [];
  const text = atoms.filter(atom => !MATH_FONT.test(atom.font));
  // In a document set in another font, Computer Modern only appears in formulas.
  const foreign = text.filter(atom => TEX_TEXT_FONT.test(atom.font)).length < text.length * .4;
  const add = (atoms: Atom[], kind: Kind) => tokens.push({ atoms, kind, text: atoms.map(atom => atom.char).join(""), ...box(atoms), base: atoms[0].base, size: atoms[0].size });
  for (let index = 0; index < atoms.length; index++) {
    const atom = atoms[index], next = () => atoms[index + 1];
    const follows = (last: Atom) => next() && Math.abs(next().base - last.base) < last.size * .05 && Math.abs(next().size - last.size) < last.size * .05 && next().x1 - last.x2 < last.size * .13 && next().x1 > last.x1;
    const math = MATH_FONT.test(atom.font) && !NOT_MATH.test(atom.char) || BRACKET_PIECES.has(atom.char) || /^[\u{1D400}-\u{1D7FF}]$/u.test(atom.char) ||
      foreign && TEX_TEXT_FONT.test(atom.font) && /[\p{L}\p{N}()[\]=+]/u.test(atom.char);
    if (/\p{L}/u.test(atom.char) && !math) {
      const word = [atom];
      while (follows(lastOf(word)!) && /[\p{L}\p{M}'’-]/u.test(next().char) && !MATH_FONT.test(next().font)) word.push(atoms[++index]);
      const text = word.map(item => item.char).join("");
      const called = follows(lastOf(word)!) && next().char === "(";
      const vector = word.length === 1 && /^(?:CMBX|SFBX|LMRoman.*Bold)/.test(atom.font);
      add(word, vector ? "math" : OPERATOR_NAMES.has(text) || called ? "name" : "word");
    } else if (math) add([atom], "math");
    else if (/\d/.test(atom.char)) {
      const digits = [atom];
      while (follows(lastOf(digits)!) && /[\d.,]/.test(next().char) && (/\d/.test(next().char) || /\d/.test(atoms[index + 2]?.char ?? "") && atoms[index + 2].item === next().item && atoms[index + 2].from === next().to)) digits.push(atoms[++index]);
      add(digits, "digit");
    } else add([atom], OPENERS.has(atom.char) ? "open" : CLOSERS.has(atom.char) ? "close" : RELATIONS.has(atom.char) ? "relation" : /[,.;!?]/.test(atom.char) ? "punctuation" : "word");
  }
  return tokens;
}

function readLines(tokens: readonly Token[], blockOf: (token: Token) => number): Line[] {
  const rows: Token[][] = [];
  for (const token of [...tokens].sort((a, b) => b.base - a.base)) {
    // A drifting baseline must not chain two lines together.
    const row = findLast(rows, row => row[0].base - token.base < Math.min(row[0].size, token.size) * .12);
    if (row) row.push(token); else rows.push([token]);
  }
  const lines: Line[] = [];
  const close = (tokens: Token[]) => {
    const size = Math.max(...tokens.map(token => token.size));
    lines.push({ tokens, x1: tokens[0].x1, x2: Math.max(...tokens.map(token => token.x2)), base: tokens[0].base, size, block: blockOf(tokens[0]) });
  };
  for (const row of rows) {
    row.sort((a, b) => a.x1 - b.x1);
    let current = [row[0]];
    for (const token of row.slice(1)) {
      const last = lastOf(current)!, gap = token.x1 - last.x2, size = Math.max(last.size, token.size);
      if (gap > size * 4 || gap > size && blockOf(last) !== blockOf(token)) { close(current); current = []; }
      current.push(token);
    }
    close(current);
  }
  return lines;
}

const words = (tokens: readonly Token[]) => tokens.filter(token => token.kind === "word");
const hasMath = (tokens: readonly Token[]) => tokens.some(token => token.kind === "math");
/** A comma or an arrow alone is not worth a formula. */
const hasSubstance = (atoms: readonly Atom[]) => atoms.some(atom => /[\p{L}\p{N}∞∅]/u.test(atom.char));
const isNumber = (tokens: readonly Token[]) => /^\([A-Z]?\.?\d+(?:[.\-–]\d+)*[a-z]?\)$/.test(tokens.map(token => token.text).join(""));

/** The parts of one prose line that read as formulas. */
function inlineFormulas(line: Line, extra: readonly Token[], rules: readonly MathRule[]): PdfFormula[] {
  type Unit = { tokens: Token[]; kind: Kind; x1: number; x2: number; rules: MathRule[]; loose?: boolean };
  const bars = rules.flatMap(rule => {
    const over = [...line.tokens, ...extra].filter(token => middle(token) > rule.x1 - 1 && middle(token) < rule.x2 + 1);
    const root = rule.root !== undefined ? undefined : [...line.tokens, ...extra].find(token => token.text === "√" && Math.abs(token.x2 - rule.x1) < line.size * .35);
    const below = over.filter(token => token.atoms[0].top <= rule.y + 1), above = over.filter(token => token.atoms[0].bottom >= rule.y - 1);
    // Anything else, such as an underlined word, is not part of a formula.
    const drawn = rule.root !== undefined || root ? below.length > 0 : above.length > 0 && below.length > 0 || below.length > 0 && !above.length && over.every(token => token.kind === "math");
    return drawn && words(over).length <= 1 && (above.length > 0 || root || rule.root !== undefined || !words(over).length) ? [{ rule, tokens: root ? [root, ...over] : over }] : [];
  });
  const units: Unit[] = [];
  const barred = new Set<Token>();
  for (const { rule, tokens } of bars.sort((a, b) => (b.rule.x2 - b.rule.x1) - (a.rule.x2 - a.rule.x1))) {
    const same = units.find(unit => rule.x1 >= unit.x1 - 1 && rule.x2 <= unit.x2 + 1);
    const fresh = tokens.filter(token => !barred.has(token));
    fresh.forEach(token => barred.add(token));
    if (same) { same.rules.push(rule); same.tokens.push(...fresh); }
    else units.push({ tokens: fresh, kind: "math", x1: Math.min(rule.x1, ...tokens.map(token => token.x1)), x2: rule.x2, rules: [rule] });
  }
  for (const token of line.tokens) if (!barred.has(token)) units.push({ tokens: [token], kind: token.kind, x1: token.x1, x2: token.x2, rules: [] });
  units.sort((a, b) => a.x1 - b.x1);
  for (const token of [...extra].sort((a, b) => a.x1 - b.x1)) {
    if (barred.has(token)) continue;
    const host = units.find(unit => unit.kind === "math" && middle(token) > unit.x1 && middle(token) < unit.x2) ??
      findLast(units, unit => unit.x1 < token.x1 + 1);
    if (!host || token.x1 - host.x2 > line.size * .5) { units.push({ tokens: [token], kind: "word", x1: token.x1, x2: token.x2, rules: [] }); units.sort((a, b) => a.x1 - b.x1); continue; }
    host.tokens.push(token);
    host.x2 = Math.max(host.x2, token.x2);
    if (token.kind === "math" && (host.kind === "digit" || host.kind === "word" && host.tokens[0].text.length === 1)) host.kind = "math";
  }
  const formulas: PdfFormula[] = [];
  const gapAfter = (list: Unit[], index: number) => list[index + 1] ? list[index + 1].x1 - list[index].x2 : Infinity;
  const char = (unit: Unit) => unit.tokens[0].text;
  const bracket = (unit: Unit) => OPENERS.has(char(unit)) ? 1 : CLOSERS.has(char(unit)) ? -1 : 0;
  const keep = (list: Unit[]) => {
    // "equation L (3)": a spaced bracket with nothing but a number belongs to the sentence.
    const aside = list.findIndex((unit, index) => index > 0 && char(unit) === "(" && gapAfter(list, index - 1) > line.size * .2 && !RELATIONS.has(char(list[index - 1])) &&
      list[index + 1]?.kind === "digit" && list[index + 2] && char(list[index + 2]) === ")");
    if (aside > 0) { keep(list.slice(0, aside)); keep(list.slice(aside + 3)); return; }
    let changed = true;
    while (changed && list.length) {
      changed = false;
      // Brackets without a partner belong to the sentence.
      const open: number[] = [];
      const lonely: number[] = [];
      list.forEach((unit, index) => {
        if (unit.tokens.length > 1 && unit.tokens[0].atoms.length > 1) return;
        const side = bracket(unit);
        if (side > 0) open.push(index);
        // Half-open intervals such as [a, b) pair different brackets.
        else if (side < 0 && open.pop() === undefined) lonely.push(index);
      });
      lonely.push(...open);
      if (lonely.length) {
        const at = Math.min(...lonely);
        keep(list.slice(0, at));
        list = list.slice(at + 1);
        changed = true;
        continue;
      }
      let depth = 0;
      const comma = list.findIndex(unit => { depth += bracket(unit); return depth === 0 && unit.kind === "punctuation"; });
      if (comma >= 0) { keep(list.slice(0, comma)); list = list.slice(comma + 1); changed = true; continue; }
      const first = list[0], last = lastOf(list)!;
      const trailing = last.kind === "relation" || last.kind === "name" || /^[,.;:]$/.test(char(last)) && last.tokens.length === 1 ||
        last.kind === "digit" && list.length > 1 && list[list.length - 2]!.kind !== "relation" && !RELATIONS.has(char(list[list.length - 2]!)) && gapAfter(list, list.length - 2) > line.size * .12;
      const leading = first.kind === "relation" || /^[,.;:]$/.test(char(first)) && first.tokens.length === 1 ||
        first.kind === "digit" && list.length > 1 && list[1].kind !== "relation" && !RELATIONS.has(char(list[1])) && gapAfter(list, 0) > line.size * .12;
      if (trailing) { list = list.slice(0, -1); changed = true; }
      else if (leading) { list = list.slice(1); changed = true; }
    }
    const tokens = list.flatMap(unit => unit.tokens), atoms = tokens.flatMap(token => token.atoms);
    if (hasMath(tokens) && hasSubstance(atoms)) formulas.push({ atoms, rules: list.flatMap(unit => unit.rules), display: false, number: [], base: line.base });
  };
  let current: Unit[] = [];
  units.forEach((unit, index) => {
    const breaks = unit.kind === "word" || current.length > 0 && unit.x1 - lastOf(current)!.x2 > line.size * 1.2;
    if (breaks) { keep(current); current = []; }
    // A name counts only when the maths it applies to follows it.
    if (unit.kind !== "word" && (unit.kind !== "name" || gapAfter(units, index) < line.size * .4)) current.push(unit);
  });
  keep(current);
  return formulas;
}

/** Formulas of a page, found from its fonts, sizes, positions and drawn lines. */
export function findPdfFormulas(layout: PageLayout, ink: PdfMathInk): PdfFormula[] {
  if (![...ink.fonts.values()].some(font => MATH_FONT.test(font))) return [];
  const atoms = readAtoms(layout, ink);
  const tokens = readTokens(atoms);
  if (!hasMath(tokens)) return [];
  const blocks = new Map(layout.runs.map(run => [run.itemIndex, run.blockId]));
  const blockOf = (token: Token) => blocks.get(token.atoms[0].item) ?? -1;
  const lines = readLines(tokens, blockOf);
  const sizes = atoms.map(atom => atom.size).sort((a, b) => a - b);
  const em = sizes[Math.floor(sizes.length / 2)];
  const wide = lines.filter(line => line.x2 - line.x1 > em * 12 && words(line.tokens).length >= 4);
  // The text column a position belongs to: the nearest full line across it.
  const columnOf = (at: { x1: number; x2: number; base: number }) => wide.filter(line => middle(at) > line.x1 - em && middle(at) < line.x2 + em)
    .sort((a, b) => Math.abs(a.base - at.base) - Math.abs(b.base - at.base))[0];

  // Some browser exports draw a root's sign and bar as one shape around what it covers.
  const rules = [...ink.rules];
  const shapes = ink.shapes.filter(shape => {
    const inside = atoms.filter(atom => middle(atom) > shape.x1 && middle(atom) < shape.x2 && atom.base > shape.bottom - em * .3 && atom.base + atom.size * .4 < shape.top + 1);
    if (!inside.length || shape.x2 - shape.x1 > em * 40 || shape.top - shape.bottom > em * 5) return true;
    const gap = Math.min(...inside.map(atom => atom.x1)) - shape.x1;
    if (gap < em * .4 || gap > em * 1.4 || shape.top - Math.max(...inside.map(atom => atom.base + atom.size * .5)) > em * .8) return true;
    rules.push({ x1: shape.x1 + gap - em * .1, x2: shape.x2, y: shape.top, root: shape.x1 });
    return false;
  });

  const kinds = new Map<Line, "prose" | "display" | "loose">();
  const underBar = (line: Line) => rules.some(rule => middle(line) > rule.x1 && middle(line) < rule.x2 && line.x2 - line.x1 < rule.x2 - rule.x1 + em * .5 && rule.x2 - rule.x1 < em * 25 &&
    Math.abs(line.base + em * .25 - rule.y) < em * 1.3 && lines.some(other => other !== line && Math.sign(other.base + em * .25 - rule.y) !== Math.sign(line.base + em * .25 - rule.y) &&
      Math.abs(other.base + em * .25 - rule.y) < em * 1.3 && middle(other) > rule.x1 && middle(other) < rule.x2));
  for (const line of lines) {
    const prose = words(line.tokens);
    if (line.size < em * .85 && prose.length <= 2 && line.x2 - line.x1 < em * 8) { kinds.set(line, "loose"); continue; }
    if (!prose.length && !hasMath(line.tokens)) { kinds.set(line, line.tokens.some(token => token.kind === "name") ? "prose" : "loose"); continue; }
    if (prose.length && prose.length <= 4 && underBar(line)) { kinds.set(line, "loose"); continue; }
    const letters = prose.reduce((sum, token) => sum + token.text.length, 0), all = line.tokens.reduce((sum, token) => sum + token.text.length, 0);
    const column = columnOf(line);
    // A formula as wide as its column still has its number or a large operator to tell it from prose.
    const standsAlone = !column || line.x1 - column.x1 > em * .9 || !prose.length && (isNumber(line.tokens.slice(-3)) || line.tokens.some(token => BIG_OPERATORS.has(token.text) && token.atoms[0].top - token.atoms[0].bottom > em * 1.3));
    kinds.set(line, hasMath(line.tokens) && line.tokens[0].kind !== "word" && prose.length <= 3 && letters <= all * .5 && standsAlone ? "display" : "prose");
  }
  // The condition of a case may stand apart from its value.
  for (const line of lines) if (kinds.get(line) === "prose" && words(line.tokens).length <= 3 && lines.some(other => kinds.get(other) === "display" && Math.abs(other.base - line.base) < em * .15 && line.x1 > other.x2 && line.x1 - other.x2 < em * 3.5)) kinds.set(line, "display");
  const prose = lines.filter(line => kinds.get(line) === "prose");
  const formulas: PdfFormula[] = [];
  const extras = new Map<Line, Token[]>(), rest: Line[] = [], numbers: Line[] = [];
  for (const line of lines) {
    if (kinds.get(line) === "prose") continue;
    if (kinds.get(line) === "loose" && isNumber(line.tokens)) { numbers.push(line); continue; }
    const host = prose.filter(other => Math.abs(other.base - line.base) < em * .95 && line.x1 > other.x1 - em * .5 && line.x1 < other.x2 + em * .6)
      .sort((a, b) => Math.abs(a.base - line.base) - Math.abs(b.base - line.base))[0];
    // A line of small characters can hold the scripts of several prose lines' formulas, so split by position.
    if (host) extras.set(host, [...extras.get(host) ?? [], ...line.tokens]); else rest.push(line);
  }
  const onLine = (rule: MathRule) => {
    // A root's bar can be as close to the line above as to its own.
    const sign = tokens.find(token => token.text === "√" && Math.abs(token.x2 - rule.x1) < token.size * .35 && Math.abs(token.atoms[0].top - rule.y) < token.size * .4);
    const at = sign ? sign.base + em * .25 : rule.y;
    return prose.filter(line => rule.y > line.base - em * .5 && rule.y < line.base + em * 1.5 && rule.x1 > line.x1 - em && rule.x2 < line.x2 + em)
    .sort((a, b) => Math.abs(a.base + em * .25 - at) - Math.abs(b.base + em * .25 - at))[0];
  };
  const ruled = new Map(rules.map(rule => [rule, onLine(rule)]));
  for (const line of prose) {
    const extra = extras.get(line) ?? [];
    if (!hasMath(line.tokens) && !hasMath(extra)) continue;
    formulas.push(...inlineFormulas(line, extra, rules.filter(rule => ruled.get(rule) === line)));
  }

  // Everything left stands on its own. Neighbouring pieces form one display.
  const pieces = rest.map(line => {
    let tokens = line.tokens;
    let number: Atom[] = [];
    for (let index = tokens.length - 3; index > 0; index--) {
      if (isNumber(tokens.slice(index)) && tokens[index].x1 - tokens[index - 1].x2 > em * .9) { number = tokens.slice(index).flatMap(token => token.atoms); tokens = tokens.slice(0, index); break; }
    }
    const atoms = tokens.flatMap(token => token.atoms);
    return { atoms, number, box: box(atoms), column: columnOf({ ...box(atoms), base: line.base }) };
  });
  const groups = pieces.map((piece, index) => ({ pieces: [piece], index }));
  const find = (index: number): number => groups[index].index === index ? index : (groups[index].index = find(groups[index].index));
  const near = (a: Shape, b: Shape) => {
    const across = Math.max(a.x1, b.x1) - Math.min(a.x2, b.x2), down = Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top);
    return across < em * 2.6 && down < 0 || across < 0 && down < em * .85;
  };
  const barFor = (rule: MathRule) => ({ x1: rule.x1, x2: rule.x2, top: rule.y + 1, bottom: rule.y - 1 });
  const union = (a: number, b: number) => { groups[find(a)].index = find(b); };
  for (let a = 0; a < pieces.length; a++) for (let b = a + 1; b < pieces.length; b++) {
    const first = pieces[a].column, second = pieces[b].column;
    if (first && second && (first.x2 < second.x1 || second.x2 < first.x1)) continue;
    if (near(pieces[a].box, pieces[b].box)) union(a, b);
  }
  const free = rules.filter(rule => !ruled.get(rule));
  for (const rule of free) {
    const touching = pieces.flatMap((piece, index) => near(piece.box, barFor(rule)) && piece.box.x1 < rule.x2 + em && piece.box.x2 > rule.x1 - em * 2 ? [index] : []);
    touching.slice(1).forEach(index => union(touching[0], index));
  }
  // Pieces around a drawn bracket stand or fall together.
  for (const shape of shapes) {
    if (shape.x2 - shape.x1 > em * 3) continue;
    const touching = pieces.flatMap((piece, index) => near(piece.box, shape) ? [index] : []);
    touching.slice(1).forEach(index => union(touching[0], index));
  }
  for (const root of new Set(pieces.map((_, index) => find(index)))) {
    const members = pieces.filter((_, index) => find(index) === root);
    const atoms = members.flatMap(piece => piece.atoms);
    if (!atoms.some(atom => MATH_FONT.test(atom.font) && !NOT_MATH.test(atom.char)) || !hasSubstance(atoms)) continue;
    const extent = box(atoms);
    const number = members.flatMap(piece => piece.number);
    if (!number.length) {
      const beside = numbers.find(line => line.base < extent.top && line.base > extent.bottom - em * .5 && (line.x1 > extent.x2 + em || line.x2 < extent.x1 - em) && columnOf(line) === columnOf({ ...extent, base: line.base }));
      if (beside) number.push(...beside.tokens.flatMap(token => token.atoms));
    }
    formulas.push({ atoms, number, display: true, base: (extent.top + extent.bottom) / 2,
      rules: free.filter(rule => rule.x1 > extent.x1 - em && rule.x2 < extent.x2 + em && rule.y < extent.top + em * .5 && rule.y > extent.bottom - em * .3) });
  }
  const used = new Set(formulas.flatMap(formula => [...formula.atoms, ...formula.number]));
  // Limits or scripts that ended up on their own belong to something near them.
  const orphans = atoms.filter(atom => !used.has(atom) && atom.size < em * .85 && MATH_FONT.test(atom.font));
  const small = formulas.filter(formula => formula.display && formula.atoms.every(atom => atom.size < em * .85));
  orphans.push(...small.flatMap(formula => formula.atoms));
  return formulas.filter(formula => {
    formula.lossy = ink.lossy;
    if (small.includes(formula)) return false;
    const extent = box(formula.atoms);
    const own = new Set(formula.atoms);
    // Something inside its outline that it does not account for would go missing too.
    if (atoms.some(atom => !own.has(atom) && !formula.number.includes(atom) && middle(atom) > extent.x1 && middle(atom) < extent.x2 && atom.base + atom.size * .25 < extent.top + em * .1 && atom.base + atom.size * .25 > extent.bottom - em * .1)) return false;
    if (orphans.some(atom => middle(atom) > extent.x1 - em && middle(atom) < extent.x2 + em * .5 && atom.top > extent.bottom - em * .7 && atom.bottom < extent.top + em * .7)) return false;
    // A drawn bracket or arrow that is not text would silently go missing.
    return !shapes.some(shape => shape.x1 < extent.x2 && shape.x2 > extent.x1 && shape.bottom < extent.top && shape.top > extent.bottom &&
      !(shape.x1 <= extent.x1 && shape.x2 >= extent.x2 && shape.top >= extent.top - em * .3 && shape.bottom <= extent.bottom + em * .3));
  });
}

const PLACEHOLDER = 0xE200;

/** The selected text of a page with its formulas as TeX, or null when it has none that read clearly. */
export function readSelectedMath(layout: PageLayout, formulas: readonly PdfFormula[], slice: Pick<PageSelectionSlice, "start" | "end">, accepts: (tex: string) => boolean): PdfQuoteSegment[][] | null {
  const { start, end } = slice;
  const runs = layout.runs.map((run, index) => {
    if (index < start.runIndex || index > end.runIndex) return { run, from: 0, to: 0 };
    return { run, from: index === start.runIndex ? start.offset : 0, to: index === end.runIndex ? end.offset : run.text.length };
  });
  const byItem = new Map<number, typeof runs>();
  for (const entry of runs) byItem.set(entry.run.itemIndex, [...byItem.get(entry.run.itemIndex) ?? [], entry]);
  const find = (atom: Atom) => byItem.get(atom.item)?.find(({ run, from, to }) => atom.from >= run.sourceOffset + from && atom.to <= run.sourceOffset + to);
  const edits = new Map<LayoutRun, { cuts: { from: number; to: number; insert: string }[]; change: Partial<LayoutRun> }>();
  const edit = (run: LayoutRun) => { let value = edits.get(run); if (!value) edits.set(run, value = { cuts: [], change: {} }); return value; };
  const found: { tex: string; display: boolean }[] = [];
  for (const formula of formulas) {
    const selected = formula.atoms.filter(find);
    if (!selected.length || !hasSubstance(selected) || found.length > 6000) continue;
    const whole = selected.length === formula.atoms.length;
    const holds = (atoms: readonly Atom[], rule: MathRule, above: boolean) => atoms.some(atom => middle(atom) > rule.x1 - 1 && middle(atom) < rule.x2 + 1 && (above ? atom.base >= rule.y - 1 : atom.base < rule.y - 1));
    // With half a fraction selected there is no fraction to write.
    const rules = whole ? formula.rules : formula.rules.filter(rule => [true, false].every(above => holds(selected, rule, above) || !holds(formula.atoms, rule, above)));
    const tex = mathTex(selected, rules, formula.lossy);
    if (!tex || !accepts(tex)) continue;
    const related = selected.some(atom => COMPARISONS.has(atom.char) || BIG_OPERATORS.has(atom.char)) || /\\(?:frac|sqrt|begin)(?![a-z])/.test(tex);
    // Symbols spread out without a sign between them are the cells of a table.
    if (!related && /\\q?quad[^]*\\q?quad/.test(tex)) continue;
    const display = formula.display && related;
    const entries = selected.map(atom => ({ atom, run: find(atom)!.run }));
    const first = display ? entries.reduce((a, b) => b.run.runIndex < a.run.runIndex ? b : a)
      : entries.reduce((a, b) => { const on = (entry: typeof a) => Math.abs(entry.atom.base - formula.base) < entry.atom.size * .12; return on(b) && !on(a) || on(a) === on(b) && b.atom.x1 < a.atom.x1 ? b : a; });
    const mark = String.fromCharCode(PLACEHOLDER + found.length);
    found.push({ tex, display });
    for (const run of new Set(entries.map(entry => entry.run))) {
      const own = entries.filter(entry => entry.run === run).map(entry => entry.atom).sort((a, b) => a.from - b.from);
      // Spaces between two characters of the formula go with it.
      const cuts: { from: number; to: number; insert: string }[] = [];
      for (const atom of own) {
        const from = atom.from - run.sourceOffset, to = atom.to - run.sourceOffset, last = lastOf(cuts);
        if (last && !run.text.slice(last.to, from).trim()) last.to = to; else cuts.push({ from, to, insert: "" });
      }
      if (run === first.run) cuts.find(cut => first.atom.from - run.sourceOffset >= cut.from && first.atom.from - run.sourceOffset < cut.to)!.insert = mark;
      const target = edit(run);
      target.cuts.push(...cuts);
      if (display) target.change = { paragraphId: -found.length };
    }
    if (display) {
      for (const atom of formula.number) { const run = find(atom)?.run; if (run) edit(run).change = { paragraphId: -found.length, blockId: first.run.blockId, lineId: first.run.lineId, spaceBefore: true }; }
      continue;
    }
    // The gaps that matter are those around the whole formula.
    const extent = box(selected), size = first.atom.size;
    const inside = new Set(entries.map(entry => entry.run));
    const neighbours = [first.run.runIndex - 1, Math.max(...entries.map(entry => entry.run.runIndex)) + 1];
    const beside = (index: number) => { const run = layout.runs[index]; return run && run.lineId === first.run.lineId && !inside.has(run) ? run : undefined; };
    const scale = extent.x1 / Math.max(first.run.rect.x, 1e-6);
    const before = beside(neighbours[0]), after = beside(neighbours[1]);
    if (before && !first.run.spaceBefore && extent.x1 - (before.rect.x + before.rect.width) * scale > size * .14) edit(first.run).change.spaceBefore = true;
    if (after && !after.spaceBefore && after.rect.x * scale - extent.x2 > size * .14) edit(after).change.spaceBefore = true;
  }
  if (!found.length) return null;
  const changed = runs.map(({ run, from, to }) => {
    const own = edits.get(run);
    let text = "", at = from;
    for (const cut of (own?.cuts ?? []).sort((a, b) => a.from - b.from)) { text += run.text.slice(at, cut.from) + cut.insert; at = cut.to; }
    return { ...run, ...own?.change, text: text + run.text.slice(at, Math.max(at, to)) };
  });
  const { text } = extractSliceText({ ...layout, runs: changed }, start.runIndex, 0, end.runIndex, changed[end.runIndex].text.length);
  const relation = /(?:[=<>+\-,(]|\\(?:leq|geq|neq|approx|equiv|in|to|times|cdot|subset|subseteq))$/;
  return text.split(/\n+/).map(paragraph => {
    const segments: PdfQuoteSegment[] = [];
    for (const char of paragraph) {
      const formula = found[char.charCodeAt(0) - PLACEHOLDER];
      const last = lastOf(segments), earlier = segments[segments.length - 2];
      // A formula that wraps onto the next line continues after its sign.
      if (formula && last === " " && typeof earlier === "object" && !earlier.display && !formula.display && relation.test(earlier.tex) && accepts(`${earlier.tex} ${formula.tex}`))
        segments.splice(-2, 2, { tex: `${earlier.tex} ${formula.tex}`, display: false });
      else if (formula) segments.push(formula);
      else if (typeof lastOf(segments) === "string") segments[segments.length - 1] += char;
      else segments.push(char);
    }
    return segments;
  });
}

/** Text for the clipboard, in the form that notes and most Markdown apps read as maths. */
export function mathMarkdown(paragraphs: readonly PdfQuoteSegment[][]): string {
  return paragraphs.map(segments => segments.map((segment, index) => {
    if (typeof segment === "string") return typeof segments[index - 1] === "object" && (segments[index - 1] as { display: boolean }).display ? segment.trimStart() : segment;
    if (segment.display) return `$$\n${segment.tex}\n$$${segments[index + 1] ? "\n" : ""}`;
    return `$${segment.tex}$${typeof segments[index + 1] === "object" ? " " : ""}`;
  }).join("")).join("\n\n");
}
