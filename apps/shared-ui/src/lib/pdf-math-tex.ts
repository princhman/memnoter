import {
  ACCENTS, BIG_OPERATORS, BRACKET_PIECES, CLOSERS, COMPARISON_TEX, findLast, findLastIndex, FUNCTIONS, isUpright, lastOf, MATH_SYMBOLS, OPENERS,
} from "./pdf-math-symbols.ts";

/** One printed character, in PDF points with y pointing up. */
export type MathAtom = {
  char: string;
  x1: number; x2: number; top: number; bottom: number;
  /** Text baseline. Glyphs that hang from it carry the baseline their centre implies. */
  base: number;
  size: number;
  /** The PDF's own font name, without its subset prefix. */
  font: string;
};
/** A drawn horizontal line: a fraction bar, the top of a root, or an overline. */
export type MathRule = { x1: number; x2: number; y: number; /** Left edge of a root sign that is part of the same drawing. */ root?: number };

type Box = {
  tex: string;
  x1: number; x2: number; top: number; bottom: number; base: number; size: number;
  /** Characters this box stands for, so that no glyph is dropped unnoticed. */
  count: number;
  char?: string;
  font?: string;
  operator?: boolean;
  tall?: boolean;
  /** A finished fraction, root or bracket group. */
  solid?: boolean;
  /** Height of a fraction's bar, which lines up with the surrounding signs at any size. */
  axis?: number;
};
class Unreadable extends Error {}
/** Set while reading a formula from a page whose text lacks some of its glyphs. */
let gapsMatter = false;

const width = (box: { x1: number; x2: number }) => box.x2 - box.x1;
const centre = (box: { x1: number; x2: number }) => (box.x1 + box.x2) / 2;
const middle = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
const total = (boxes: readonly Box[]) => boxes.reduce((sum, box) => sum + box.count, 0);
const byX = (a: Box, b: Box) => a.x1 - b.x1 || b.base - a.base;
const isRomanLetter = (box: Box) => !!box.char && /^\p{L}$/u.test(box.char) && isUpright(box.font ?? "");

function bounds(boxes: readonly (Box | MathAtom)[]) {
  return {
    x1: Math.min(...boxes.map(box => box.x1)), x2: Math.max(...boxes.map(box => box.x2)),
    top: Math.max(...boxes.map(box => box.top)), bottom: Math.min(...boxes.map(box => box.bottom)),
  };
}

/** A letter in the alphabet its font or its code point says. */
function letterTex(char: string, font: string): string | null {
  const plain = char.normalize("NFKC");
  if (!/^[A-Za-z0-9]$/.test(plain)) return null;
  const code = char.codePointAt(0)!;
  let style = "";
  if (code >= 0x1D400 && code <= 0x1D7FF) {
    if (code < 0x1D434) style = "mathbf";
    else if (code < 0x1D468) style = "";
    else if (code < 0x1D49C) style = "boldsymbol";
    else if (code < 0x1D504) style = "mathcal";
    else if (code < 0x1D538) style = "mathfrak";
    else if (code < 0x1D56C) style = "mathbb";
    else if (code < 0x1D5A0) style = "mathfrak";
    else if (code < 0x1D670) style = "mathsf";
    else if (code < 0x1D6A8) style = "mathtt";
    else if (code < 0x1D7D8) style = "mathbf";
    else if (code < 0x1D7E2) style = "mathbb";
    else style = "mathsf";
  } else if (code > 0x7f) style = /[ℬℰℱℋℐℒℳℛ]/u.test(char) ? "mathcal" : /[ℭℌℑℜℨ]/u.test(char) ? "mathfrak" : /[ℂℍℕℙℚℝℤ]/u.test(char) ? "mathbb" : "";
  else if (/MSBM|KaTeX_AMS|MathJax_AMS|BBOLD|DSROM|Blackboard/i.test(font)) style = "mathbb";
  else if (/EUFM|Fraktur/i.test(font)) style = "mathfrak";
  else if (/RSFS|KaTeX_Script/i.test(font)) style = "mathscr";
  else if (/CMSY|CMBSY|MathSymbols|Caligraphic|EUSM/i.test(font) && /[A-Z]/.test(plain)) style = "mathcal";
  else if (/CMMIB|Math.*Bold|Bold.*Math/i.test(font)) style = "boldsymbol";
  else if (/Bold|CMBX|SFBX/i.test(font)) style = "mathbf";
  else if (/SansSerif|CMSS|LMSans/i.test(font)) style = "mathsf";
  else if (/Typewriter|CMTT|LMMono/i.test(font)) style = "mathtt";
  else if (/[A-Za-z]/.test(plain) && isUpright(font)) style = /Italic|CMTI/i.test(font) ? "mathit" : "mathrm";
  return style ? `\\${style}{${plain}}` : plain;
}

function atomTex({ char, font }: MathAtom): string {
  const symbol = BIG_OPERATORS.get(char) ?? MATH_SYMBOLS.get(char);
  if (symbol) return /^\p{Script=Greek}$/u.test(char) && /CMMIB|Math.*Bold|Bold.*Math/i.test(font) ? `\\boldsymbol{${symbol}}` : symbol;
  const letter = letterTex(char, font);
  if (letter) return letter;
  if (/^[=<>+*/|()[\],.;:!?'-]$/.test(char)) return char;
  // Greek and other letters also exist as styled code points.
  const plain = MATH_SYMBOLS.get(char.normalize("NFKC"));
  if (plain) return plain;
  if (ACCENTS.has(char) || BRACKET_PIECES.has(char) || char === "\u0338" || char === "\uE020" || char === "√") return "";
  throw new Unreadable(`No TeX for ${JSON.stringify(char)}`);
}

/** Join TeX without letting a command swallow the letter after it. */
function join(parts: readonly string[]): string {
  let out = "";
  for (const part of parts) {
    if (!part) continue;
    if (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(part)) out += " ";
    out += part;
  }
  return out;
}
// Always braced: notes read an unbraced script as running on, so b_m\} would take the bracket along.
const group = (tex: string) => `{${tex}}`;

function replace(boxes: Box[], used: readonly Box[], made: Box) {
  const gone = new Set(used);
  return [...boxes.filter(box => !gone.has(box)), made];
}

/** Boxes stacked against a bar: the nearest first, stopping at the first clear gap. */
function against(boxes: readonly Box[], { y }: MathRule, above: boolean, others: readonly MathRule[]): Box[] {
  // Another bar in between means the box belongs to that one.
  const side = boxes.filter(box => (above ? middle(box) > y : middle(box) < y) && !others.some(other => centre(box) > other.x1 - 1 && centre(box) < other.x2 + 1 &&
    (above ? other.y > y && other.y < middle(box) : other.y < y && other.y > middle(box))))
    .sort((a, b) => above ? a.bottom - b.bottom : b.top - a.top);
  const taken: Box[] = [];
  let edge = y;
  for (const box of side) {
    const gap = above ? box.bottom - edge : edge - box.top;
    if (gap > box.size * .75) break;
    taken.push(box);
    edge = above ? Math.max(edge, box.top) : Math.min(edge, box.bottom);
  }
  return taken;
}

function joinBracketPieces(boxes: Box[]): Box[] {
  const pieces = boxes.filter(box => box.char && BRACKET_PIECES.has(box.char));
  if (!pieces.length) return boxes;
  let rest = boxes;
  const open = new Set(pieces);
  for (const piece of pieces) {
    if (!open.has(piece)) continue;
    const delimiter = BRACKET_PIECES.get(piece.char!)!;
    // One column can hold several brackets, on separate lines of a display.
    const column = pieces.filter(other => open.has(other) && BRACKET_PIECES.get(other.char!) === delimiter && Math.abs(other.x1 - piece.x1) < piece.size * .2)
      .sort((a, b) => b.top - a.top);
    const stack = [column[0]];
    for (const next of column.slice(1)) {
      if (Math.min(...stack.map(box => box.bottom)) - next.top > piece.size * .5) break;
      stack.push(next);
    }
    stack.forEach(box => open.delete(box));
    const box = bounds(stack);
    rest = replace(rest, stack, { ...box, char: delimiter, tex: MATH_SYMBOLS.get(delimiter) ?? delimiter, tall: true,
      size: piece.size, base: middle(box) - piece.size * .25, count: total(stack), font: piece.font });
  }
  return rest;
}

/** TeX draws matrix dots as separate full stops. */
function joinDots(boxes: Box[]): Box[] {
  let rest = boxes;
  const dots = boxes.filter(box => box.char === "." || box.char === "\u00B7" || box.char === "⋅").sort((a, b) => a.x1 - b.x1 || b.base - a.base); // lint-allow: middle-dot
  const used = new Set<Box>();
  for (const first of dots) {
    if (used.has(first)) continue;
    const step = (from: Box, dx: number, dy: number) => dots.find(dot => dot !== from && !used.has(dot) && dot.char === first.char &&
      Math.abs(dot.x1 - from.x1 - dx) < first.size * .08 && Math.abs(dot.base - from.base - dy) < first.size * .08);
    for (const second of dots) {
      const dx = second.x1 - first.x1, dy = second.base - first.base;
      if (second === first || used.has(second) || second.char !== first.char || dx < -.01 || Math.hypot(dx, dy) > first.size * .75 || Math.hypot(dx, dy) < first.size * .15 || dy > first.size * .02) continue;
      const third = step(second, dx, dy);
      if (!third) continue;
      const vertical = dx < first.size * .08, flat = Math.abs(dy) < first.size * .04;
      if (first.char !== "." && !flat) continue;
      const trio = [first, second, third];
      trio.forEach(dot => used.add(dot));
      const tex = vertical ? "\\vdots" : !flat ? "\\ddots" : first.char === "." ? "\\ldots" : "\\cdots";
      rest = replace(rest, trio, { ...bounds(trio), tex, size: first.size, base: flat ? first.base : second.base, count: total(trio) });
      break;
    }
  }
  return rest;
}

function joinAccents(boxes: Box[]): Box[] {
  let rest = boxes;
  for (const accent of boxes) {
    const command = accent.char && ACCENTS.get(accent.char);
    if (!command) continue;
    const under = rest.filter(box => box !== accent && !(box.char && ACCENTS.has(box.char)) && box.size >= accent.size * .9 &&
      centre(accent) > box.x1 - box.size * .1 && centre(accent) < box.x2 + box.size * .25 &&
      accent.base > box.base - box.size * .15 && accent.base < box.base + box.size)
      .sort((a, b) => Math.abs(centre(a) - centre(accent)) - Math.abs(centre(b) - centre(accent)))[0];
    if (!under) throw new Unreadable("An accent has no letter");
    rest = replace(rest, [accent, under], { ...under, char: undefined, tex: `${command}{${under.tex}}`, top: Math.max(under.top, under.base + under.size * .9), count: accent.count + under.count });
  }
  return rest;
}

/** A slash printed over a relation negates it. */
function joinNegations(boxes: Box[]): Box[] {
  let rest = boxes;
  for (const slash of boxes.filter(box => box.char === "\u0338" || box.char === "\uE020")) {
    const over = rest.filter(box => box !== slash && box.char && Math.abs(box.base - slash.base) < slash.size * .2 && box.x2 > slash.x1 - slash.size * .1)
      .sort((a, b) => Math.abs(a.x1 - slash.x1) - Math.abs(b.x1 - slash.x1))[0];
    if (!over) throw new Unreadable("A negation has no relation");
    const tex = over.char === "=" ? "\\neq" : over.char === "∈" ? "\\notin" : `\\not${over.tex}`;
    rest = replace(rest, [slash, over], { ...over, char: undefined, tex, count: slash.count + over.count });
  }
  return rest;
}

/** Turn bars into fractions, roots and overlines, and tall brackets into groups, inside out. */
function joinStructures(boxes: Box[], rules: readonly MathRule[]): Box[] {
  let rest = boxes;
  const isTall = (box: Box) => !!box.char && !box.solid && (box.tall || box.top - box.bottom > box.size * 1.15);
  const jobs = [...rules].map(rule => ({ rule, width: rule.x2 - rule.x1 }));
  const pairs: { open: Box; close: Box; width: number }[] = [];
  const tall = rest.filter(box => isTall(box) && (OPENERS.has(box.char!) || CLOSERS.has(box.char!))).sort((a, b) => a.x1 - b.x1);
  const stack: Box[] = [];
  for (const box of tall) {
    if (OPENERS.has(box.char!)) { stack.push(box); continue; }
    const at = findLastIndex(stack, open => Math.abs(middle(open) - middle(box)) < box.size * .3 && Math.abs(open.top - open.bottom - box.top + box.bottom) < box.size * .4);
    if (at < 0) continue;
    pairs.push({ open: stack[at], close: box, width: box.x2 - stack[at].x1 });
    stack.length = at;
  }
  const paired = new Set(pairs.flatMap(pair => [pair.open, pair.close]));
  for (const box of tall) {
    if (paired.has(box)) continue;
    // Only a brace before several cases stands alone.
    if (box.char === "{") pairs.push({ open: box, close: box, width: Infinity }); else throw new Unreadable("A tall bracket has no partner");
  }
  const bars = new Set(rules);
  for (const job of [...jobs, ...pairs].sort((a, b) => a.width - b.width)) {
    if ("rule" in job) {
      const { rule } = job;
      bars.delete(rule);
      const others = [...bars];
      const slack = 1.2;
      const within = rest.filter(box => centre(box) > rule.x1 - slack && centre(box) < rule.x2 + slack);
      const below = against(within, rule, false, others);
      const radical = rest.find(box => box.char === "√" && Math.abs(box.x2 - rule.x1) < box.size * .35 && Math.abs(box.top - rule.y) < box.size * .4);
      if (radical || rule.root !== undefined) {
        const inside = below.filter(box => box !== radical);
        if (!inside.length) throw new Unreadable("A root is empty");
        const x1 = radical?.x1 ?? rule.root ?? rule.x1;
        const size = Math.max(...inside.map(box => box.size));
        // A small number in the crook of the root is its degree.
        const degree = rest.filter(box => box !== radical && box.size < size * .75 && box.base < rule.y && box.base > (radical ? middle(radical) : rule.y - size * .6) && box.x2 < x1 + size * .7 && box.x1 > x1 - size * .4);
        const content = flat(inside);
        const made: Box = { x1: Math.min(x1, ...degree.map(box => box.x1)), x2: rule.x2, top: rule.y + 1, bottom: Math.min(...inside.map(box => box.bottom)), base: content.base,
          size: content.size, count: total(inside) + (radical?.count ?? 0) + total(degree), solid: true,
          tex: `\\sqrt${degree.length ? `[${flat(degree).tex}]` : ""}{${content.tex}}` };
        rest = replace(rest, [...inside, ...degree, ...radical ? [radical] : []], made);
        continue;
      }
      const above = against(within, rule, true, others);
      if (above.length && below.length) {
        const numerator = flat(above), denominator = flat(below);
        const size = Math.max(numerator.size, denominator.size);
        rest = replace(rest, [...above, ...below], { x1: rule.x1, x2: rule.x2, top: Math.max(...above.map(box => box.top)), bottom: Math.min(...below.map(box => box.bottom)),
          base: rule.y - size * .25, axis: rule.y, size, count: total(above) + total(below), solid: true, tex: `\\frac{${numerator.tex}}{${denominator.tex}}` });
      } else if (below.length) {
        const content = flat(below);
        rest = replace(rest, below, { ...bounds(below), top: rule.y, base: content.base, size: content.size, count: total(below), solid: true, tex: `\\overline{${content.tex}}` });
      } else throw new Unreadable("A line has nothing under it");
      continue;
    }
    const { open, close } = job;
    if (!rest.includes(open) || !rest.includes(close)) throw new Unreadable("A bracket is broken");
    const cases = open === close;
    const inside = rest.filter(box => box !== open && box !== close && centre(box) > open.x2 - open.size * .2 && (cases || centre(box) < close.x1 + close.size * .2) &&
      middle(box) < open.top + open.size * .3 && middle(box) > open.bottom - open.size * .3);
    const rows = splitRows(inside);
    if (cases && rows.length < 2) throw new Unreadable("A tall bracket has no partner");
    const content = rows.length > 1 ? grid(rows) : flat(inside).tex;
    const environment = cases ? "cases" : ({ "()": "pmatrix", "[]": "bmatrix", "{}": "Bmatrix" })[`${open.char}${close.char}`];
    let tex: string;
    if (rows.length > 1 && environment) tex = `\\begin{${environment}} ${content} \\end{${environment}}`;
    else {
      const body = rows.length > 1 ? `\\begin{matrix} ${content} \\end{matrix}` : content;
      tex = join([`\\left${open.tex}`, /^[A-Za-z]/.test(body) && /[A-Za-z]$/.test(open.tex) ? " " : "", body]) + `${/\\[A-Za-z]+$/.test(body) ? " " : ""}\\right${close.tex}`;
    }
    const used = [open, ...inside, ...cases ? [] : [close]];
    const box = bounds(used);
    const size = Math.max(...inside.map(item => item.size), open.size * .9);
    rest = replace(rest, used, { ...box, tex, size, base: middle(open) - size * .25, count: total(used), solid: true });
  }
  return rest;
}

/** Full-size rows of a matrix or of several aligned lines. Scripts follow the nearest row. */
function splitRows(boxes: readonly Box[]): Box[][] {
  if (!boxes.length) return [];
  const size = Math.max(...boxes.filter(box => !box.operator).map(box => box.size), 0) || boxes[0].size;
  const main = boxes.filter(box => box.size > size * .85 || box.solid).sort((a, b) => b.base - a.base);
  const rows: Box[][] = [];
  for (const box of main) {
    const row = lastOf(rows);
    if (row && row[0].base - box.base < size * .75) row.push(box); else rows.push([box]);
  }
  if (rows.length < 2) return [[...boxes]];
  // Limits of a sum and shifted scripts are smaller; everything else must sit on a row.
  const bases = rows.map(row => row.reduce((sum, box) => sum + box.base, 0) / row.length);
  for (const box of boxes) {
    if (main.includes(box)) continue;
    let nearest = 0;
    bases.forEach((base, index) => { if (Math.abs(base - box.base) < Math.abs(bases[nearest] - box.base)) nearest = index; });
    rows[nearest].push(box);
  }
  return rows;
}

function grid(rows: readonly Box[][]): string {
  const all = rows.flat();
  const size = Math.max(...all.map(box => box.size));
  const columns: { x1: number; x2: number }[] = [];
  for (const box of [...all].sort(byX)) {
    const column = lastOf(columns);
    if (column && box.x1 - column.x2 < size * .55) column.x2 = Math.max(column.x2, box.x2);
    else columns.push({ x1: box.x1, x2: box.x2 });
  }
  return rows.map(row => columns.map(column => {
    const cell = row.filter(box => centre(box) >= column.x1 && centre(box) <= column.x2);
    return cell.length ? flat(cell).tex : "";
  }).join(" & ")).join(" \\\\ ");
}

/** Read one row: letters, their scripts and limits, and function names. */
function flat(boxes: readonly Box[]): { tex: string; base: number; size: number } {
  if (!boxes.length) return { tex: "", base: 0, size: 1 };
  const plain = boxes.filter(box => !box.operator && !box.tall && !box.solid);
  const size = Math.max(...(plain.length ? plain : boxes).map(box => box.size));
  const big = boxes.filter(box => box.size > size * .85 || box.operator || box.solid && box.size > size * .85);
  // The baseline most of the full-size characters share.
  const base = [...big].sort((a, b) => big.filter(box => Math.abs(box.base - b.base) < size * .1).length - big.filter(box => Math.abs(box.base - a.base) < size * .1).length ||
    a.x1 - b.x1)[0].base;
  // Text-style fractions are set in small type around the same axis.
  const small = boxes.filter(box => box.axis !== undefined && !big.includes(box) && Math.abs(box.axis - base - size * .25) < size * .12);
  const main = [...small, ...big.filter(box => Math.abs(box.base - base) < size * (box.operator || box.solid || box.tall ? .4 : .12))].sort(byX);
  if (!main.length) throw new Unreadable("No baseline");
  type Nucleus = { boxes: Box[]; tex: string; x1: number; x2: number; limits: boolean; above: Box[]; below: Box[]; name?: string };
  const nuclei: Nucleus[] = [];
  for (let index = 0; index < main.length; index++) {
    const box = main[index];
    if (isRomanLetter(box)) {
      const word = [box];
      while (main[index + 1] && isRomanLetter(main[index + 1]) && main[index + 1].font === box.font && main[index + 1].x1 - lastOf(word)!.x2 < size * .15) word.push(main[++index]);
      if (word.length > 1) {
        const name = word.map(letter => letter.char).join("");
        nuclei.push({ boxes: word, x1: word[0].x1, x2: lastOf(word)!.x2, limits: /^(arg)?(max|min)$|^(lim|sup|inf|limsup|liminf|det|Pr|gcd)$/.test(name), above: [], below: [], name,
          tex: FUNCTIONS.has(name) ? `\\${name}` : "" });
        continue;
      }
    }
    nuclei.push({ boxes: [box], x1: box.x1, x2: box.x2, limits: !!box.operator, above: [], below: [], tex: box.tex });
  }
  const scripts = boxes.filter(box => !main.includes(box)).sort(byX);
  // Limits first: a run of small characters centred over or under its operator.
  const loose = new Set(scripts);
  for (const nucleus of nuclei.filter(item => item.limits)) {
    const body = bounds(nucleus.boxes);
    const ink = nucleus.name ? { top: base + size * .7, bottom: base - size * .25 } : body;
    for (const above of [true, false]) {
      const side = [...loose].filter(box => box.size < size * .85 && (above ? box.base >= ink.top - size * .15 : box.top <= ink.bottom + size * .35));
      const row: Box[] = [];
      for (const box of side.sort(byX)) {
        if (row.length && box.x1 - Math.max(...row.map(item => item.x2)) > box.size * .7) {
          if (row.some(item => item.x2 > body.x1 && item.x1 < body.x2)) break;
          row.length = 0;
        }
        row.push(box);
      }
      if (!row.length) continue;
      const extent = bounds(row);
      if (Math.abs(centre(extent) - centre(body)) > size * .45) continue;
      row.forEach(box => loose.delete(box));
      (above ? nucleus.above : nucleus.below).push(...row);
    }
  }
  const prefix: { above: Box[]; below: Box[] } = { above: [], below: [] };
  const placed: { box: Box; side: Box[]; nested?: boolean }[] = [];
  for (const box of scripts) {
    if (!loose.has(box)) continue;
    if (box.size > size * .9) throw new Unreadable("A full-size character is off the line");
    // A script of a script stays with the script it follows.
    const host = findLast(placed, item => !!(box.size < item.box.size * .85 || item.nested && item === lastOf(placed) && Math.abs(box.size - item.box.size) < box.size * .1) &&
      Math.abs(box.base - item.box.base) < item.box.size * .6 && box.x1 >= item.box.x1 && box.x1 - item.box.x2 < box.size * .5);
    if (host) { host.side.push(box); placed.push({ box, side: host.side, nested: true }); continue; }
    const nucleus = findLast(nuclei, item => centre(box) > item.x1 + Math.min(width(item) * .5, size * .3));
    const target = nucleus ?? prefix;
    const gap = nucleus ? box.x1 - Math.max(nucleus.x2, ...[...nucleus.above, ...nucleus.below].map(item => item.x2)) : 0;
    if (gap > size * .6) throw new Unreadable("A script is far from its letter");
    const structure = nucleus?.boxes.some(item => item.solid || item.operator || item.tall);
    const shift = box.base - base;
    if (nucleus && !structure && OPENERS.has(nucleus.boxes[0].char ?? "")) throw new Unreadable("A script follows an opening bracket");
    const side = shift > size * (structure ? .25 : .18) ? target.above : shift < -size * .05 ? target.below : null;
    if (!side) throw new Unreadable("A small character is on the line");
    side.push(box);
    placed.push({ box, side });
  }
  const parts: string[] = [];
  const script = (box: Box[], mark: "^" | "_") => box.length ? `${mark}${group(flat(box).tex)}` : "";
  if (prefix.above.length || prefix.below.length) parts.push(`{}${script(prefix.below, "_")}${script(prefix.above, "^")}`);
  let previous: Nucleus | undefined;
  const bars = nuclei.filter(item => item.boxes[0].char === "∣").length;
  nuclei.forEach((nucleus, index) => {
    const next = nuclei[index + 1];
    let tex = nucleus.tex;
    // The same bar marks an absolute value and a condition; only the condition has room around it.
    if (nucleus.boxes[0].char === "∣" && nucleus.boxes.length === 1) tex = previous && next && bars === 1 && nucleus.x1 - previous.x2 > size * .2 && next.x1 - nucleus.x2 > size * .2 ? "\\mid" : "|";
    if (nucleus.name && !tex) {
      const callable = nucleus.limits || nucleus.above.length || nucleus.below.length || next && (OPENERS.has(next.boxes[0].char ?? "") || next.boxes[0].solid) && next.x1 - nucleus.x2 < size * .35;
      const close = (other: Nucleus | undefined, gap: number) => !!other && gap > size * .12;
      tex = callable ? `\\operatorname${nucleus.limits ? "*" : ""}{${nucleus.name}}`
        : `\\text{${close(previous, previous ? nucleus.x1 - previous.x2 : 0) ? " " : ""}${nucleus.name}${close(next, next ? next.x1 - nucleus.x2 : 0) ? " " : ""}}`;
    }
    if (previous) {
      const gap = nucleus.x1 - Math.max(previous.x2, ...[...previous.above, ...previous.below].map(box => box.x2));
      if (gapsMatter && gap > size * .5 && previous.tex !== ",") throw new Unreadable("A glyph may be missing");
      if (gap > size * 1.7) parts.push("\\qquad "); else if (gap > size * .85) parts.push("\\quad ");
    }
    const primes = nucleus.above.filter(box => box.char === "′");
    const above = nucleus.above.filter(box => box.char !== "′");
    const down = script(nucleus.below, "_");
    const up = script(above, "^");
    // Primes are superscripts too, so another one has to follow them directly.
    parts.push(tex + (primes.length ? "'".repeat(primes.length) + up + down : down + up));
    previous = nucleus;
  });
  return { tex: join(parts).replace(/\s+/g, " ").trim(), base, size };
}

/** The first relation sign that is not inside braces, brackets or an environment. */
function relationAt(line: string): number {
  let depth = 0;
  for (const { 0: token, index } of line.matchAll(/\\(?:[A-Za-z]+|.)|[{}=<>]/g)) {
    if (token === "{" || token === "\\left" || token === "\\begin") depth++;
    else if (token === "}" || token === "\\right" || token === "\\end") depth--;
    else if (!depth && COMPARISON_TEX.has(token)) return index;
  }
  return -1;
}

/** Rebuild the TeX of one formula from where its characters stand, or null when any of it is unclear. */
export function mathTex(atoms: readonly MathAtom[], rules: readonly MathRule[], lossy = false): string | null {
  if (!atoms.length) return null;
  gapsMatter = lossy;
  try {
    let boxes: Box[] = atoms.map(atom => ({
      ...atom, tex: atomTex(atom), count: 1, operator: BIG_OPERATORS.has(atom.char),
      tall: OPENERS.has(atom.char) || CLOSERS.has(atom.char) ? atom.top - atom.bottom > atom.size * 1.15 : undefined,
    }));
    boxes = joinStructures(joinNegations(joinAccents(joinDots(joinBracketPieces(boxes)))), rules);
    if (total(boxes) !== atoms.length || boxes.some(box => box.char === "√")) return null;
    const rows = splitRows(boxes);
    if (rows.length === 1) return flat(boxes).tex;
    const lines = rows.map(row => flat(row).tex);
    if (!lines.every(line => relationAt(line) >= 0)) return null;
    return `\\begin{aligned} ${lines.map(line => {
      const at = relationAt(line);
      return `${line.slice(0, at)}&${line.slice(at)}`;
    }).join(" \\\\ ")} \\end{aligned}`;
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}
