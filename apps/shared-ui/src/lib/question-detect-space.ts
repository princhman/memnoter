// Finds the answer space on a page (dotted and ruled lines, empty boxes and
// grids) so crops end at the last printed content. Coordinates are fractions of
// the page, origin top left. No pdf.js imports: the operator codes are passed in.
import { makeRows, type Word } from "./question-detect.ts";

export type Box = [x0: number, y0: number, x1: number, y1: number];
/**
 * One drawn subpath or image. `straight` means only horizontal and vertical
 * edges. `pen` means stroked with a round cap and join, as handwriting is.
 */
export type Graphic = { box: Box; straight: boolean; image: boolean; pen?: boolean };
/**
 * `hidden` is answer space, `ignored` is page furniture (frames, margin rules,
 * footers), and `weak` (a lone marks label) counts only right after content.
 */
export type AnswerSpace = { hidden: Box[]; ignored: Box[]; weak: Box[] };

const LEADER = /(?:\.\s?){6,}|_{4,}|…{2,}|(?:·\s?){6,}/g; // lint-allow: middle-dot
const MARKS = /[[(]\s*\d{1,2}\s*(?:marks?)?\s*[\])]|\(?\s*total\b[^)\]]*marks?[^)\]]*[)\]]?/gi;
const BOILERPLATE = /continue[sd]? (?:on|over)\b|\bcont(?:\.|inued)? on (?:the )?next page|^\W*(?:please )?turn over|turn over\W*$|end of (?:questions?|paper)|do not write (?:on|outside|in|below)|leave blank|blank page|paper total|total for (?:the |this )?paper|©|copyright|^\*.*\*$/i;
const ANSWER_LABEL = /^(?:answers?|ans\b|working|space for|reason|similarity|difference|explanation|[a-z]\s*=|=)/i;
// A heading for the writing space below it, alone on its line.
const WRITE_HERE = /^(?:(?:ionic |word |balanced )?(?:equation|observation|explanation)|answers?|working)\s*:?$/i;
const CAPTION = /^(?:figure|fig\.|table|diagram|graph)\s*\d/i;

const overlaps = (a: Box, b: Box, gap: number) => a[0] <= b[2] + gap && b[0] <= a[2] + gap && a[1] <= b[3] + gap && b[1] <= a[3] + gap;
const union = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

type Ops = Record<"save" | "restore" | "transform" | "paintFormXObjectBegin" | "paintFormXObjectEnd" | "beginAnnotation" | "endAnnotation" | "constructPath" | "endPath" | "setFillRGBColor" | "setStrokeRGBColor" | "setFont" | "showText" | "setTextRenderingMode" | "setLineCap" | "setLineJoin" | "setGState" | "stroke" | "closeStroke" | "fill" | "eoFill" | "paintImageXObject" | "paintInlineImageXObject" | "paintImageMaskXObject" | "paintSolidColorImageMask", number>;

const multiply = (a: number[], b: number[]) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

/** What a page draws besides text, from its pdf.js operator list. `viewport` is the page at scale 1. */
export function pageGraphics(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: Ops, viewport: { width: number; height: number; transform: number[] }): Graphic[] {
  const { width: W, height: H } = viewport;
  const out: Graphic[] = [];
  let state = { matrix: viewport.transform, fill: "#000000", stroke: "#000000", cap: 0, join: 0 };
  const saved: (typeof state)[] = [];
  const point = (x: number, y: number) => {
    const m = state.matrix;
    return [(m[0] * x + m[2] * y + m[4]) / W, (m[1] * x + m[3] * y + m[5]) / H];
  };
  const bounds = (points: number[][]): Box => [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))];
  let annotation = 0;
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i], args = argsArray[i] as unknown[];
    // Annotations draw in their own coordinates; ink ones are passed in by their rectangles.
    if (op === ops.beginAnnotation) annotation++;
    else if (op === ops.endAnnotation) annotation--;
    else if (annotation) continue;
    else if (op === ops.save) saved.push({ ...state });
    else if (op === ops.restore || op === ops.paintFormXObjectEnd) state = saved.pop() ?? state;
    else if (op === ops.transform) state.matrix = multiply(state.matrix, args as number[]);
    else if (op === ops.paintFormXObjectBegin) { saved.push({ ...state }); if (args[0]) state.matrix = multiply(state.matrix, args[0] as number[]); }
    else if (op === ops.setLineCap) state.cap = Number(args[0]);
    else if (op === ops.setLineJoin) state.join = Number(args[0]);
    else if (op === ops.setGState) for (const [key, value] of args[0] as [string, number][]) { if (key === "LC") state.cap = value; else if (key === "LJ") state.join = value; }
    else if (op === ops.setFillRGBColor) state.fill = String(args[0]).toLowerCase();
    else if (op === ops.setStrokeRGBColor) state.stroke = String(args[0]).toLowerCase();
    else if (op === ops.paintImageXObject || op === ops.paintInlineImageXObject || op === ops.paintImageMaskXObject || op === ops.paintSolidColorImageMask) {
      const box = bounds([point(0, 0), point(1, 0), point(0, 1), point(1, 1)]);
      // Old Ghostscript files draw each rule as a stretched one-pixel mask.
      const rule = box[3] - box[1] < 0.004;
      out.push({ box, straight: rule, image: !rule });
    } else if (op === ops.constructPath) {
      const paint = args[0] as number, data = (args[1] as (ArrayLike<number> | null)[])[0];
      const stroked = paint === ops.stroke || paint === ops.closeStroke, filled = paint === ops.fill || paint === ops.eoFill;
      const white = stroked ? state.stroke === "#ffffff" : filled ? state.fill === "#ffffff" : state.fill === "#ffffff" && state.stroke === "#ffffff";
      if (paint === ops.endPath || white || !data) continue;
      let points: number[][] = [], straight = true;
      const pen = stroked && state.cap === 1 && state.join === 1;
      const flush = () => { if (points.length > 1) out.push({ box: bounds(points), straight, image: false, pen }); points = []; straight = true; };
      const to = (x: number, y: number) => {
        const next = point(x, y), last = points[points.length - 1];
        if (last && Math.abs(next[0] - last[0]) * W > 0.6 && Math.abs(next[1] - last[1]) * H > 0.6) straight = false;
        points.push(next);
      };
      for (let at = 0; at < data.length;) {
        const code = data[at++];
        if (code === 0) { flush(); to(data[at++], data[at++]); }
        else if (code === 1) to(data[at++], data[at++]);
        else if (code === 2 || code === 3) {
          const controls = code === 2 ? 3 : 2;
          for (let n = 0; n < controls; n++) points.push(point(data[at++], data[at++]));
          straight = false;
        } else if (points.length) points.push(points[0]);
      }
      flush();
    }
  }
  return out;
}

/**
 * Fonts that are only ever painted invisibly: the text a scanner read from
 * handwriting or an image, which is not on the page to be seen.
 */
export function invisibleFonts(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: Ops): Set<string> {
  const hidden = new Set<string>(), shown = new Set<string>();
  let state = { font: "", mode: 0 };
  const saved: (typeof state)[] = [];
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i], args = argsArray[i] as unknown[];
    if (op === ops.save) saved.push({ ...state });
    else if (op === ops.restore) state = saved.pop() ?? state;
    else if (op === ops.setFont) state.font = String(args[0]);
    else if (op === ops.setTextRenderingMode) state.mode = Number(args[0]);
    else if (op === ops.showText) (state.mode === 3 ? hidden : shown).add(state.font);
  }
  return new Set([...hidden].filter(font => !shown.has(font)));
}

/** Graphics that touch, gathered into one figure, table, box or line each. */
function clusters(graphics: Graphic[]): Graphic[] {
  const sorted = [...graphics].sort((a, b) => a.box[1] - b.box[1]);
  const parent = sorted.map((_, i) => i);
  const root = (i: number): number => parent[i] === i ? i : (parent[i] = root(parent[i]));
  sorted.forEach((g, i) => {
    for (let j = i + 1; j < sorted.length && sorted[j].box[1] <= g.box[3] + 0.003; j++)
      if (overlaps(g.box, sorted[j].box, 0.003)) parent[root(j)] = root(i);
  });
  const made = new Map<number, Graphic>();
  sorted.forEach((g, i) => {
    const whole = made.get(root(i));
    made.set(root(i), whole ? { box: union(whole.box, g.box), straight: whole.straight && g.straight, image: whole.image || g.image } : g);
  });
  return [...made.values()];
}

/**
 * Handwriting: pen strokes on or between answer lines, grids or empty boxes,
 * except those beside printed text.
 */
function handwriting(words: Word[], graphics: Graphic[]) {
  const middle = ([x0, y0, x1, y1]: Box) => [(x0 + x1) / 2, (y0 + y1) / 2];
  // A long straight stroke is a ruled line, and a very long curve a plotted graph.
  const pen = graphics.filter(g => g.pen && Math.max(g.box[2] - g.box[0], g.box[3] - g.box[1]) < (g.straight ? 0.08 : 0.25));
  if (!pen.length) return new Set<Graphic>();
  const rows = makeRows(words);
  const ruled = graphics.filter(g => g.straight && !g.image && !pen.includes(g)).map(g => g.box);
  const lines = ruled.filter(([x0, y0, x1, y1]) => y1 - y0 < 0.008 && x1 - x0 > 0.5);
  for (const row of rows) if (row.t.search(LEADER) >= 0) lines.push([row.x, row.y1, row.x1, row.y1]);
  const boxes = ruled.filter(([x0, y0, x1, y1]) => x1 - x0 > 0.4 && y1 - y0 > 0.06
    && !words.some(w => { const [x, y] = middle([w[0], w[1], w[2], w[3]]); return x > x0 && x < x1 && y > y0 && y < y1; }));
  const printed = rows.filter(row => {
    const left = row.t.replace(LEADER, " ").replace(MARKS, " ").trim();
    return left && !BOILERPLATE.test(left);
  });
  return new Set(pen.filter(g => {
    const [x, y] = middle(g.box);
    // Writing sits on its line, so the line is mostly below it.
    return (lines.some(line => x > line[0] - 0.06 && x < line[2] + 0.06 && line[1] - y > -0.03 && line[1] - y < 0.05)
      || boxes.some(box => x > box[0] && x < box[2] && y > box[1] && y < box[3]))
      && !printed.some(row => y > row.y0 - 0.004 && y < row.y1 + 0.004);
  }));
}

export function answerSpace(words: Word[], drawn: Graphic[]): AnswerSpace {
  const strokes = handwriting(words, drawn);
  const graphics = drawn.filter(g => !strokes.has(g));
  const hidden: Box[] = [...strokes].map(g => g.box), ignored: Box[] = [], weak: Box[] = [];
  const content: ReturnType<typeof makeRows> = [];
  const labels: { row: (typeof content)[number]; text: string }[] = [];
  for (const row of makeRows(words)) {
    const box: Box = [row.x, row.y0, row.x1, row.y1];
    const text = row.t.replace(LEADER, " ").replace(MARKS, " ").replace(/\s+/g, " ").trim();
    // "3", "Time taken = s": too little left beside the line to be a question.
    const short = text.split(" ").length <= (text.includes("=") ? 5 : 3) && text.length <= 30;
    // A footer barcode is drawn taller than its "*X123*" text reports.
    if (row.y0 > 0.85 && /^\*.*\*$/.test(row.t.trim())) ignored.push([0, row.y0 - 0.02, 1, 1]);
    else if (row.t.search(LEADER) >= 0 && short) hidden.push(box);
    else if (BOILERPLATE.test(row.t.trim()) || (row.y0 > 0.88 && /^(?:part [ivx]+, )?paper \d{1,2}$/i.test(row.t.trim())) || (row.y0 > 0.88 && /^\W*(?:page )?\d{1,3}\W*$/i.test(text))) ignored.push(box);
    else if (!text || (/^\d{1,2}$/.test(text) && row.x > 0.85)) weak.push(box);
    else {
      content.push(row);
      if (short) labels.push({ row, text });
    }
  }

  // Page frames and margin rules would otherwise count as content on every line.
  const inner: Graphic[] = [];
  for (const g of graphics) {
    const [x0, y0, x1, y1] = g.box;
    if (y0 > 0.9) ignored.push(g.box); // footer barcodes and rules
    else if (!g.image && x1 - x0 > 0.6 && y1 - y0 > 0.5) ignored.push([x0, y0, x0 + 0.006, y1], [x1 - 0.006, y0, x1, y1], [x0, y0, x1, y0 + 0.004], [x0, y1 - 0.004, x1, y1]);
    else if (g.straight && x1 - x0 < 0.01 && y1 - y0 > 0.4) ignored.push(g.box);
    else inner.push(g);
  }

  const lines: Box[] = [];
  const printed = content.filter(row => !ANSWER_LABEL.test(row.t));
  for (const { box, straight, image } of clusters(inner)) {
    if (!straight || image) continue;
    const [x0, y0, x1, y1] = box;
    const width = x1 - x0, height = y1 - y0, flat = height < 0.008;
    if (flat ? width < 0.08 : width < 0.03) continue;
    // Text inside: a table. A caption or a run of axis numbers: a figure to read or draw on.
    if (words.some(w => !/^[._…\u00b7]+$/.test(w[4]) && (w[0] + w[2]) / 2 > x0 + 0.002 && (w[0] + w[2]) / 2 < x1 - 0.002 && (w[1] + w[3]) / 2 > y0 + 0.002 && (w[1] + w[3]) / 2 < y1 - 0.002
      && printed.some(row => (w[1] + w[3]) / 2 >= row.y0 && (w[1] + w[3]) / 2 <= row.y1))) continue;
    if (!flat && content.some(row => CAPTION.test(row.t) && row.y1 > y0 - 0.05 && row.y0 < y1 + 0.05)) continue;
    const ticks = words.filter(w => /^-?\d+(?:\.\d+)?$/.test(w[4])
      && ((w[2] <= x0 + 0.005 && w[2] > x0 - 0.04 && w[3] > y0 - 0.01 && w[1] < y1 + 0.01) || (w[1] >= y1 - 0.005 && w[1] < y1 + 0.025 && w[0] > x0 - 0.02 && w[2] < x1 + 0.02)));
    if (ticks.length >= 3) continue;
    // A fraction bar or a ruled expression has text right above and right below it.
    const near = (side: (row: (typeof content)[number]) => boolean) => content.some(row => side(row) && row.x < x1 && row.x1 > x0);
    if (flat && near(r => r.y1 > y0 - 0.006 && r.y0 < y0 - 0.006) && near(r => r.y0 < y1 + 0.006 && r.y1 > y1 + 0.006)) continue;
    // A tick box beside an option belongs to that line.
    if (!flat && height < 0.06 && width < 0.12 && printed.some(row => (row.y0 + row.y1) / 2 > y0 && (row.y0 + row.y1) / 2 < y1)) continue;
    hidden.push(box);
    if (flat) lines.push(box);
  }

  for (const { row, text } of labels)
    if (WRITE_HERE.test(text) && [...lines, ...hidden].some(([x0, y0, x1]) => y0 > row.y1 - 0.004 && y0 - row.y1 < 0.08 && x1 > row.x && x0 < row.x1 + 0.3))
      hidden.push([row.x, row.y0, row.x1, row.y1]);
  // "Answer ______ cm": the words around a ruled line are part of the answer space.
  for (const { row, text } of labels) {
    if (text.length > 16) continue;
    const onLine = lines.some(([x0, y0, x1]) => Math.abs(y0 - row.y1) < 0.008 && x1 > row.x && (ANSWER_LABEL.test(text) || text.includes("=") || x0 >= row.x1 - 0.01 && x0 - row.x1 < 0.1));
    if (onLine) hidden.push([row.x, row.y0, row.x1, row.y1]);
  }
  return { hidden, ignored, weak };
}

/** Per pixel row of a crop: is there content, only a marks label, or only answer space. */
export const Ink = { Blank: 0, Content: 1, Weak: 2, Answer: 3 } as const;
export type Ink = (typeof Ink)[keyof typeof Ink];

/**
 * The runs of rows to keep, as [first, end) pixel rows. Blank space and answer
 * space are dropped from both ends; where they sit between two pieces of
 * content, the crop is split around them. `page` is the page height in pixels.
 */
export function contentSpans(rows: ArrayLike<Ink>, page: number): [number, number][] {
  const spans: [number, number][] = [];
  let answered = false;
  for (let y = 0; y < rows.length; y++) {
    const ink = rows[y], last = spans[spans.length - 1];
    if (ink === Ink.Answer) answered = true;
    if (ink !== Ink.Content && ink !== Ink.Weak) continue;
    const gap = last ? y - last[1] : 0;
    if (ink === Ink.Weak && (!last || answered || gap > 0.035 * page)) continue;
    if (!last || (answered && gap > 0.012 * page) || gap > 0.1 * page) spans.push([y, y + 1]);
    else last[1] = y + 1;
    answered = false;
  }
  return spans;
}

/**
 * Where to cut near pixel row `at` without going through a line of text: the
 * nearest place with no ink on either side, or `at` when there is none within
 * `reach` rows. A cut at y separates row y - 1 from row y.
 */
export function clearCut(inked: (row: number) => boolean, at: number, reach: number): number {
  for (let step = 0; step <= reach; step++)
    for (const y of step ? [at - step, at + step] : [at]) if (!inked(y - 1) && !inked(y)) return y;
  return at;
}
