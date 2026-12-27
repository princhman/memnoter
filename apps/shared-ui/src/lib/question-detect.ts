// Finds exam questions and their parts in a PDF's text layer, with fixed rules
// and no network or OCR. All coordinates are fractions of the displayed page,
// origin top left. Word extraction is in question-detect-words.ts.

export type Word = [x0: number, y0: number, x1: number, y1: number, text: string];
export type BoldSpan = [x: number, y0: number, y1: number];
export type PageWords = { words: Word[]; bold: BoldSpan[] };
export type Row = { x: number; x1: number; y0: number; y1: number; t: string; col: number; dx: number; bold: boolean; k: number;
  /** Where each word starts on the page, to find a label set mid-row. */
  starts?: [x0: number, x1: number, text: string][] };

type Kind = "num" | "dec" | "alpha" | "roman" | "item";
type Level = [kind: Kind, value: string];
/** `x` is set for a label that starts mid-row, as in parts set out in columns: where it starts on the page. */
export type DetectedLabel = { stack: Level[]; path: string; depth: number; s: number; e: number; col: number; x?: number };
export type DetectedPage = {
  /** False for pages without a readable text layer (scans, screenshots). */
  usable: boolean;
  cover: boolean;
  /** Body rows: everything but headers, footers and cover pages. */
  rows: Row[];
  bottom: number;
  /** y of each "(Total n marks)" row; it closes the open parts. */
  totals: { y0: number; y1: number; col: number }[];
  parts: DetectedLabel[];
};

const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
const FOOT = /turn over|continue[ds]|over page|end of (paper|questions)|^COMP\d|^Page \d|IB\/|^\*?[PJ] ?\d/i;
const MARKS = /\[\s*\d{1,3}\s*(marks?|pts?|points?)?\s*\]|\(\s*\d{1,3}\s*(marks?|pts?|points?)\s*\)|\b\d{1,3}\s+marks?\b/i;
const BRACKET = /\[\s*\d{1,2}\s*(marks?)?\s*\]|\(\s*\d{1,2}\s*marks?\s*\)/i;
const INSTR = /instructions|do not (?:open|turn)|write your (?:name|answers|candidate)|candidates? (?:are|should|must|may)|you (?:must|may|should) |time allowed|information for|calculators? (?:are|is|may)|black (?:ink|pen)|invigilator|formula booklet|answer (?:all|any) /gi;
const SHEET = /^(formulae?( (sheet|list|booklet))?|list of formulae|data (sheet|booklet)|periodic table.*)$/i;
const HEAD = /[[(]\s*(total\s*:?\s*)?\d+\s*marks?\s*[\])]\s*$/i;
const CONT = /continued\s*\)?\s*$|\bcont\./i;
const PROOF = /\b(hypothesis|premise|assumption|axiom|MP \d)|\(\s*(I|II|III)\s*\)\s*\[/;
const OPENS = /^(\(a\)|a[.)](?=\s|$))/;
const WEIGHT = { word: 3, camb: 2, boxed: 2, letnum: 1.6, star: 1.8, plain: 1 };

const center = (w: Word) => (w[1] + w[3]) / 2;
const line = (w: Word) => Math.floor(w[1] / 0.009);
const least = (values: number[], otherwise: number) => values.length ? Math.min(...values) : otherwise;

function mostCommon(values: number[]): [value: number, count: number] | undefined {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: [number, number] | undefined;
  for (const entry of counts) if (!best || entry[1] > best[1]) best = entry;
  return best;
}

export function makeRows(words: Word[], tolerance?: number): Row[] {
  const groups: Word[][] = [];
  for (const word of [...words].sort((a, b) => center(a) - center(b))) {
    const c = center(word), first = groups[groups.length - 1]?.[0];
    if (first && (tolerance === undefined ? first[1] - 0.002 < c && c < first[3] + 0.002 : Math.abs(c - center(first)) < tolerance)) groups[groups.length - 1].push(word);
    else groups.push([word]);
  }
  return groups.map(group => {
    group.sort((a, b) => a[0] - b[0]);
    return {
      x: group[0][0], x1: Math.max(...group.map(w => w[2])), y0: Math.min(...group.map(w => w[1])), y1: Math.max(...group.map(w => w[3])),
      t: group.map(w => w[4]).join(" "), col: 0, dx: 0, bold: false, k: -1, starts: group.map(w => [w[0], w[2], w[4]]),
    };
  });
}

/** x of the empty band between two text columns, or null. */
function gutter(words: Word[]): number | null {
  const body = words.filter(w => w[1] > 0.05 && w[1] < 0.93);
  if (body.length < 30) return null;
  const lines = (ws: Word[]) => new Set(ws.map(line));
  const good: { crossing: number; g: number }[] = [];
  for (let i = 0; i < 41; i++) {
    const g = 0.4 + i * 0.005;
    const crossed = lines(body.filter(w => w[0] < g - 0.003 && w[2] > g + 0.003));
    const left = body.filter(w => w[2] <= g + 0.003 && !crossed.has(line(w)));
    const right = body.filter(w => w[0] >= g - 0.003 && !crossed.has(line(w)));
    const nl = lines(left).size, nr = lines(right).size;
    if (nl < 10 || nr < 10 || crossed.size > 0.2 * Math.min(nl, nr) + 2) continue;
    if (Math.min(Math.max(...left.map(w => w[3])), Math.max(...right.map(w => w[3])))
      - Math.max(Math.min(...left.map(w => w[1])), Math.min(...right.map(w => w[1]))) < 0.3) continue;
    const starts = new Map<number, Word[]>();
    for (const word of right) starts.get(line(word))?.push(word) ?? starts.set(line(word), [word]);
    const rows = [...starts.values()];
    const x0 = rows.map(v => Math.min(...v.map(w => w[0])));
    const widths = rows.map(v => Math.max(...v.map(w => w[2])) - Math.min(...v.map(w => w[0]))).sort((a, b) => a - b);
    const mode = mostCommon(x0.map(x => Math.round(x * 100)))!;
    if (mode[1] < Math.max(5, 0.25 * nr) || widths[Math.floor(widths.length / 2)] < 0.15) continue;
    const numbered = rows.filter(v => {
      const first = v.reduce((a, b) => b[0] < a[0] ? b : a);
      return /^(\d{1,2}[.)]?|[AB][1-9])$/.test(first[4].split(" ")[0]) && Math.min(...v.map(w => w[0])) * 100 < mode[0] + 1.5;
    }).length;
    if (numbered < 2) continue;
    good.push({ crossing: crossed.size, g });
  }
  if (!good.length) return null;
  const low = Math.min(...good.map(c => c.crossing));
  const run = good.filter(c => c.crossing === low);
  return run[Math.floor(run.length / 2)].g;
}

/** Rows in reading order: two-column pages read top, left column, right column. */
function columnRows(words: Word[]): Row[] {
  const g = gutter(words);
  if (g === null) return sideBySide(words, makeRows(words));
  const cross = words.filter(w => w[0] < g - 0.003 && w[2] > g + 0.003);
  const full = new Set(words.filter(w => cross.some(c => Math.min(w[3], c[3]) - Math.max(w[1], c[1]) > 0.5 * (w[3] - w[1]))));
  const rest = words.filter(w => !full.has(w));
  const left = rest.filter(w => (w[0] + w[2]) / 2 < g), right = rest.filter(w => (w[0] + w[2]) / 2 >= g);
  const edge = (ws: Word[]) => least(ws.filter(w => w[1] > 0.05 && w[1] < 0.93).map(w => w[0]), 0);
  const dx = edge(right) - edge(left);
  const top = least([...left, ...right].filter(w => w[1] > 0.06).map(w => w[1]), 0);
  const columns = [
    [...full].filter(w => w[1] <= top + 0.02),
    [...left, ...[...full].filter(w => w[1] > top + 0.02)],
    right,
  ];
  return columns.flatMap((column, col) => makeRows(column).map(row => {
    const shift = col === 2 ? dx : 0;
    return { ...row, col, dx: shift, x: row.x - shift };
  }));
}

/** Two short questions next to each other on a full-width page: "9 Which ... 10 In ..." */
function sideBySide(words: Word[], rows: Row[]): Row[] {
  return rows.flatMap(row => {
    const m = /^(\d{1,2})\s+[A-Z]/.exec(row.t);
    if (!m || row.x >= 0.15) return [row];
    const within = words.filter(w => center(w) >= row.y0 - 0.001 && center(w) <= row.y1 + 0.001 && w[0] >= row.x - 0.001).sort((a, b) => a[0] - b[0]);
    const next = new RegExp(`^${Number(m[1]) + 1}($|\\s+[A-Z])`);
    let cut: number | null = null;
    for (let i = 1; i < within.length; i++) {
      const before = within[i - 1], word = within[i];
      if (word[0] > 0.45 && word[0] < 0.6 && word[0] - before[2] > 0.015 && next.test(word[4])) { cut = word[0]; break; }
    }
    if (cut === null) return [row];
    const split = cut;
    return [within.filter(w => w[0] < split), within.filter(w => w[0] >= split)].map((part, second) => {
      const made = makeRows(part, 1)[0];
      if (second) { made.dx = split - row.x; made.x = row.x; }
      return made;
    });
  });
}

/** Rows per page, or null for a page without a readable text layer. */
function pageRows(pages: PageWords[]): (Row[] | null)[] {
  // Lines repeated across pages (watermarks, running heads) don't count as real text.
  const seen = new Map<string, number>();
  for (const page of pages) for (const text of new Set(makeRows(page.words).map(r => r.t))) seen.set(text, (seen.get(text) ?? 0) + 1);
  return pages.map(page => {
    const rows = columnRows(page.words);
    const real = rows.filter(r => r.y0 > 0.06 && r.y0 < 0.93 && !(pages.length > 2 && seen.get(r.t)! > pages.length / 2) && !/www\.|\.com\b/.test(r.t))
      .reduce((sum, r) => sum + r.t.length, 0);
    if (real < 60) return null;
    for (const r of rows) r.bold = page.bold.some(([x, y0, y1]) => Math.abs(x - r.x - r.dx) < 0.01 && y0 - 0.004 <= (r.y0 + r.y1) / 2 && (r.y0 + r.y1) / 2 <= y1 + 0.004);
    return rows;
  });
}

type Label = { style: keyof typeof WEIGHT; n: number; pre: string; rest: string };

/** The label of a row that could start a top-level question. */
function numberLabel(text: string, x: number): Label | null {
  const s = text.trim();
  let m: RegExpExecArray | null;
  const label = (style: Label["style"], n: string | number, pre: string, rest: string) => ({ style, n: Number(n), pre, rest });
  if ((m = /^Stage\s+(\d{1,2})(?![\d/])\s*[-\u2014\u2013:.]\s*/.exec(s)) && x < 0.3) return label("word", m[1], "stage.", s.slice(m[0].length));
  if ((m = /^(?:Question|QUESTION|Topic|Exercise|Problem|Q\.?)\s*(\d{1,2})(?![\d/])[.):]?\s*/.exec(s)) && x < 0.3) return label("word", m[1], "", s.slice(m[0].length));
  if (x >= 0.22) return null;
  const s2 = s.replace(/^[*★]\s*/, ""), star = s2 !== s;
  const after = () => s2.slice(m![0].length);
  if ((m = /^(\d{1,2})([A-K])(?![\w)])\s*/.exec(s2))) return label("camb", m[1], "", after());
  if ((m = /^([0-3])\s(\d)\s*[-\u2014\u00b7\u2022|]+(?=\s|$)/.exec(s2)) && x < 0.16) return label("boxed", m[1] + m[2], "", `.? ${after().trim()}`);
  if ((m = /^(\d)\s(\d)(?:\s*\.\s*(\d{1,2})|(?=\s+[A-Z(‘"[]|\s*$))/.exec(s2))
    && (Number(m[1]) <= 3 || x < 0.16) && (Number(m[1] + m[2]) <= 30 || /^\s*(\.|[A-Z][a-z])/.test(after())))
    return label("boxed", m[1] + m[2], "", (m[3] ? `.${m[3]} ` : "") + after().trim());
  if ((m = /^([A-H])(\d{1,2})\s*[.):](?!\d)\s*/.exec(s2))) return label("letnum", m[2], `${m[1].toLowerCase()}.`, after());
  if ((m = /^([AB])([1-9])\s+(?=[A-Z])/.exec(s2)) && (x < 0.14 || (x > 0.48 && x < 0.6))) return label("letnum", m[2], `${m[1].toLowerCase()}.`, after());
  if ((m = /^(\d{1,2})\s*[\u2013\u2014-]\s*(\d{1,2})\s+(?=[A-Z])/.exec(s2)) && x < 0.16 && Number(m[2]) === Number(m[1]) + 1) return label("plain", m[1], "", `–${m[2]} ${after()}`);
  if ((m = /^(\d{1,2})\s*\*+\s*/.exec(s2))) return label("star", m[1], "", after());
  if ((m = /^(\d{1,2})\.(\d{1,2})(?![\d.%])\s*(?=[A-Z([]|$)/.exec(s2)) && x < 0.18) return label("plain", m[1], "", `.${m[2]} ${after()}`);
  if ((m = /^(\d{1,2})(?:\s*[.)](?!\d)|(?=\s)|$)/.exec(s2))) {
    const rest = after().trim();
    if (m[0].length === m[1].length && rest && !/^[A-Z(‘“"'[*]/.test(rest) && !(x < 0.1 && /^[a-z]\s/.test(rest))) return null;
    return label(star ? "star" : "plain", m[1], "", rest);
  }
  return null;
}

type Candidate = Label & { last: number; x: number; bold: boolean; k: number; page: number; w: number; marks: number; y: number; head: boolean; stitched?: boolean };

/** The best increasing run of question numbers over candidates in reading order. */
function chain(C: Candidate[]): [score: number, run: Candidate[]] {
  if (!C.length) return [0, []];
  const best: number[] = [], back: number[] = [];
  C.forEach((c, j) => {
    const { w, n } = c;
    let b = w * (n === 1 ? 1 : n <= 30 || c.style !== "plain" ? 0.8 : 0.05), from = -1;
    for (let i = 0; i < j; i++) {
      const d = C[i], step = n - d.last;
      let gain: number;
      if (c.pre !== d.pre) gain = n === 1 ? 0.9 : 0.3;
      else if (step === 1) gain = 1;
      else if (step === 2) gain = 0.55;
      else if (step === 3) gain = 0.3;
      else if (step > 3 && step <= 12 && c.page > d.page) gain = 0.1;
      else if (step === 0) gain = 0.02;
      else if (n === 1) gain = 0.35;
      else continue;
      const v = best[i] + gain * w;
      if (v > b) { b = v; from = i; }
    }
    best.push(b); back.push(from);
  });
  let j = 0;
  best.forEach((value, i) => { if (value > best[j]) j = i; });
  const score = best[j], run: Candidate[] = [];
  for (; j >= 0; j = back[j]) run.push(C[j]);
  return [score, run.reverse()];
}

/** Which candidates are the document's question numbering. */
function pickNumbers(C: Candidate[]): Candidate[] {
  const groups: { style: string; bold: boolean; C: Candidate[]; max: number; x: number; opens: number; score: number }[] = [];
  for (const c of [...C].sort((a, b) => a.x - b.x)) {
    let group = groups.find(g => g.style === c.style && g.bold === c.bold && c.x - g.max < 0.016);
    if (!group) groups.push(group = { style: c.style, bold: c.bold, C: [], max: c.x, x: 0, opens: 0, score: 0 });
    group.C.push(c); group.max = c.x;
  }
  if (!groups.length) return [];
  for (const g of groups) {
    g.C.sort((a, b) => a.k - b.k);
    g.x = g.C.reduce((sum, c) => sum + c.x, 0) / g.C.length;
    g.opens = g.C.filter(c => OPENS.test(c.rest)).length; // "1. a. ..." is a question, not a list item
    const marks = g.C.reduce((sum, c) => sum + c.marks, 0) / g.C.length;
    g.score = chain(g.C)[0] * (g.x < 0.14 ? 1 : 0.75) * (g.bold ? 1.25 : 1) * (1 + 0.2 * marks) * (1 + 0.5 * Math.min(g.opens, 3));
  }
  // Lists inside a question are indented: discount groups right of the outermost real sequence.
  const top = Math.max(...groups.map(g => g.score));
  const lefts = groups.filter(g => (g.opens && g.x < 0.2) || (chain(g.C)[1].length >= 2 && g.score >= 0.25 * top)).map(g => g.x);
  if (lefts.length) {
    const leftmost = Math.min(...lefts);
    for (const g of groups) if (g.x > leftmost + 0.018) g.score *= !g.opens && groups.some(o => o.opens && o.x < g.x - 0.018) ? 0.35 : 0.5;
  }
  // "1. a." fixes the question margin: nothing set further in can be the numbering.
  const margin = least(groups.filter(g => g.opens && g.x < 0.2).map(g => g.x), 1);
  const eligible = groups.filter(g => g.x <= margin + 0.03);
  if (!eligible.length) return [];
  const p = eligible.reduce((a, b) => b.score > a.score ? b : a);
  const near = groups.filter(g => g === p
    || (Math.abs(g.x - p.x) < 0.018 && (g.bold === p.bold || g.style !== "plain" || p.style !== "plain"))
    || (g.style !== "plain" && g.style === p.style) || g.style === "word"
    || (g.opens > 0 && p.opens > 0 && Math.abs(g.x - p.x) < 0.04)).flatMap(g => g.C);
  return chain(near.sort((a, b) => a.k - b.k))[1];
}

/** Pages whose numbers sit at another indent: take the ones that exactly continue the sequence. */
function stitch(main: Candidate[], C: Candidate[]): Candidate[] {
  let run = [...main];
  const pages = new Set(run.map(c => c.page));
  while (run.length) {
    const add = C.find(c => {
      const here = pages.has(c.page) ? run.filter(m => m.page === c.page) : [];
      if (run.includes(c) || (here.length && !here.some(m => Math.abs(m.x - c.x) < 0.006 && m.stitched)) || c.x >= 0.2 || c.style !== run[0].style) return false;
      const before = run.filter(m => m.k < c.k), after = run.filter(m => m.k > c.k);
      const lo = before.length ? before[before.length - 1].last : null, hi = after.length ? after[0].n : null;
      return (lo !== null && c.n === lo + 1 && (hi === null || hi > c.n)) || (lo === null && hi !== null && c.n === hi - 1);
    });
    if (!add) break;
    add.stitched = true;
    run = [...run, add].sort((a, b) => a.k - b.k);
  }
  return run;
}

// Scanned text layers read "i. ii. iii. iv." as "1. 11. m. 1v."; they are taken only in sequence.
const GARBLED: Record<string, string[]> = { i: ["1"], ii: ["11"], iii: ["111", "m"], iv: ["1v", "lV"] };

/** The part labels at the start of a row: "(a)", "ii.", "(b) (i)". */
function subLabels(text: string, stack: Level[], garbled: boolean): Level[] {
  let s = text, found: Level[] = [];
  for (;;) {
    const m = /^\(\s*([a-z]{1,4})\s*\)\s*\*?\s*|^([a-h]|i{1,3}|iv|vi{0,3})[.)](?=\s|$)\s*/.exec(s);
    const kinds = new Map<Kind, string>([...stack, ...found]);
    if (!m) {
      const g = /^(1|11|111|m|1v|lV)[.](?=\s)\s*/.exec(s);
      const roman = kinds.get("roman"), at = ROMAN.indexOf(roman ?? "");
      const next = at >= 0 && at < ROMAN.length - 1 ? ROMAN[at + 1] : "i";
      if (garbled && g && kinds.has("alpha") && GARBLED[next]?.includes(g[1])) {
        found = [...found.filter(q => q[0] !== "roman"), ["roman", next]];
        s = s.slice(g[0].length);
        continue;
      }
      return found;
    }
    const v = m[1] || m[2];
    if (ROMAN.includes(v) && !(v === "i" && kinds.get("alpha") === "h") && !(v === "v" && kinds.get("alpha") === "u")) found.push(["roman", v]);
    else if (v.length === 1 && v <= "l") found.push(["alpha", v]);
    else return found;
    s = s.slice(m[0].length);
  }
}

const REFERS = /^(?:part|parts|in|from|using|and|or|of|to|by|with|than|as|see|\S*,)$/i;
const CYRILLIC: Record<string, string> = { "а": "a", "с": "c", "е": "e" };

// Columns of parts leave a wide gap before each label; words in a sentence don't.
const COLUMN_GAP = 0.025;

/** Further part letters on the same row, when parts are set out in columns: "(a) ... (c) ... (e) ...".
 * A label after a column gap also says where its column starts. In running text only the next one counts:
 * "(ii) ... part (v) of (a)" names a part, it does not start one. */
function inlineLabels(row: Row, stack: Level[]): [kind: Kind, value: string, x?: number][] {
  let t = row.t.trim().replace(/[асе]/g, c => CYRILLIC[c]);
  const found: [Kind, string, number?][] = [];
  let cursor = 0;
  const place = (token: string) => {
    const words = row.starts;
    if (!words) return null;
    for (let i = Math.max(1, cursor); i < words.length; i++) {
      if (!words[i][2].startsWith(token) && !words[i][2].startsWith(token.slice(1))) continue;
      cursor = i + 1;
      return { x: words[i][0], column: words[i][0] - words[i - 1][1] >= COLUMN_GAP };
    }
    return null;
  };
  /** Whether a label `step` on from the last is a part, and where its column starts. */
  const accept = (token: string, step: number): [boolean, number?] => {
    if (step <= 0 || step > 5) return [false];
    const at = place(token);
    if (!at) return [true];
    if (at.column) return [true, at.x];
    return [step === 1];
  };
  const levels = new Map<Kind, string>(stack);
  const first = /^\((i|ii|iii|iv)\)\s/.exec(t);
  if (first && levels.has("roman")) {
    let at = ROMAN.indexOf(first[1]);
    for (const m of t.matchAll(/(\S+)\s+\((ii|iii|iv|v|vi|vii|viii|ix|x)\)(?=\s)/g)) {
      if (REFERS.test(m[1])) continue;
      const [ok, x] = accept(`(${m[2]})`, ROMAN.indexOf(m[2]) - at);
      if (ok) { at = ROMAN.indexOf(m[2]); found.push(["roman", m[2], x]); }
    }
    return found;
  }
  t = t.replace(/(?<![A-Za-z])B\)/g, "b)");
  const roman = ROMAN.indexOf(levels.get("roman") ?? "");
  if (roman >= 0 && roman < ROMAN.length - 1 && !/^\(?[a-h]\)/.test(t)) { // the next item of the list, set mid-row in a second column
    const next = ROMAN[roman + 1];
    if (new RegExp(`[^\\s,]\\s+\\(${next}\\)\\s+[A-Z]`).test(t) && !new RegExp(`\\b(part|parts|in|from|using|and|or|of|to|by|with|than|as|see)\\s+\\(${next}\\)`, "i").test(t))
    { const at = place(`(${next})`); return [["roman", next, at?.column ? at.x : undefined]]; }
  }
  const lead = /^\(?([a-h])\)\s/.exec(t);
  if (!lead || !levels.has("alpha")) return found;
  let current = lead[1];
  for (const m of t.matchAll(/(\S+)\s+(?:\[\s*)?\(?([a-h])\)(?=\s)/g)) {
    if (REFERS.test(m[1])) continue;
    const [ok, x] = accept(`(${m[2]})`, m[2].charCodeAt(0) - current.charCodeAt(0));
    if (ok) { current = m[2]; found.push(["alpha", current, x]); }
  }
  return found;
}

/** ["a", "b", ...] when one line holds consecutive parts from "a)" on. */
function rowOfParts(t: string): string[] | null {
  const got: string[] = [];
  for (const m of t.matchAll(/(?:^|\s)\(?([a-h])\)(?=\s|$)/g)) {
    if (!got.length && m.index !== 0) return null;
    if (m[1] === String.fromCharCode(97 + got.length)) got.push(m[1]);
  }
  return got.length >= 3 ? got : null;
}

/** "1." "2." ... set further in than the part letter they follow: items of that part. */
function numberedItems(rows: Row[], top: Map<number, Candidate>) {
  const items = new Map<number, string>();
  let px: number | null = null;
  let run: number[] = [], texts: string[] = [];
  const close = () => {
    // A run with justifications down the side is a proof, not a list of tasks.
    if (!texts.some(t => PROOF.test(t)) && run.length >= 2) run.forEach((k, n) => items.set(k, String(n + 1)));
    run = []; texts = [];
  };
  for (const row of rows) {
    const t = row.t.trim();
    let m = /^(?:\d{1,2}\s*[.)]?\s*)?\(?([a-h])[.)](?=\s)/.exec(t);
    if (top.has(row.k) || m) {
      close();
      if (m && /^1[.)]\s+\S/.test(t.slice(m[0].length).trim())) { run.push(row.k); texts.push(t); }
      px = m ? row.x + (/^\d/.test(t) ? 0.04 : 0) : null;
      continue;
    }
    m = /^(\d)[.)]\s+\S/.exec(t);
    if (m && px !== null && px + 0.015 < row.x && row.x < px + 0.12 && Number(m[1]) === run.length + 1) { run.push(row.k); texts.push(t); }
  }
  close();
  return items;
}

/**
 * "Practice" exports: every page is a "Question N" bar over a pasted screenshot
 * of that question, so the bar numbers the page. Null for other documents.
 */
function barNumbers(pages: DetectedPage[]): Map<number, { n: number; row: Row }> | null {
  const bars = new Map<number, { n: number; row: Row }>();
  pages.forEach((page, i) => {
    const row = page.rows.find(r => r.y1 > 0.055);
    const m = row && /^Question\s+(\d{1,3})\W?$/.exec(row.t.trim());
    if (row && m && row.x < 0.1 && row.y0 < 0.075) bars.set(i, { n: Number(m[1]), row });
  });
  if (!bars.size || bars.size < 0.8 * pages.length) return null;
  const [start, first] = bars.entries().next().value!;
  return [...bars].every(([i, bar]) => bar.n === first.n + i - start) ? bars : null;
}

/** Each barred page is one question; only its lettered and roman parts are looked for. */
function readBarPages(pages: DetectedPage[], bars: Map<number, { n: number; row: Row }>) {
  let stack: Level[] = [];
  pages.forEach((page, i) => {
    const bar = bars.get(i);
    const add = (s: number) => page.parts.push({ stack, path: stack.map(q => q[1]).join("."), depth: stack.length, s, e: page.bottom, col: 0 });
    if (bar) { stack = [["num", String(bar.n)]]; add(bar.row.y1 + 0.022); }
    for (const r of page.rows) {
      const t = r.t.trim();
      if (!stack.length || (bar && r.y0 <= bar.row.y0 + 0.008) || r.y0 > 0.93 || r.x >= (t.startsWith("(") ? 0.45 : 0.3)) continue;
      for (const [kind, value] of [...subLabels(t, stack, true), ...inlineLabels(r, stack)]) {
        const at = stack.findIndex(q => q[0] === kind);
        stack = [...(at < 0 ? stack : stack.slice(0, at)), [kind, value]];
        add(r.y0);
      }
    }
    for (const [n, p] of page.parts.entries()) p.e = page.parts.slice(n + 1).find(q => q.depth <= p.depth && q.s > p.s + 0.005)?.s ?? page.bottom;
  });
}

/**
 * `pages` are the document's first pages, in order; `pageCount` is how many it
 * has, which only matters when not all of them are passed.
 */
export function detectQuestionLabels(pages: PageWords[], pageCount = pages.length): DetectedPage[] {
  let C: Candidate[] = [];
  let k = 0;
  const out: DetectedPage[] = pageRows(pages).map((found, i) => {
    const rows = found ?? [];
    const full = rows.map(r => r.t).join(" ");
    const cover = !rows.some(r => BRACKET.test(r.t)) && !rows.some(r => /^\s*\(a\)/.test(r.t)) && (
      (i === 0 && pageCount > 2 && /Instructions|INSTRUCTIONS|Examiner|Candidate|CANDIDATE/.test(full))
      || (i < 3 && pageCount > 1 && new Set((full.match(INSTR) ?? []).map(m => m.toLowerCase())).size >= 2)
      || rows.slice(0, 4).some(r => SHEET.test(r.t.trim())));
    const foot = (r: Row) => r.y0 > 0.93 || r.y1 < 0.055 || (r.y0 > 0.8 && FOOT.test(r.t));
    const body = cover ? [] : rows.filter(r => !foot(r));
    const bottom = Math.min(0.93, ...rows.filter(r => foot(r) && r.y0 > 0.8).map(r => r.y0));
    for (const r of body) {
      r.k = k++;
      if (CONT.test(r.t)) continue;
      const label = numberLabel(r.t, r.x);
      if (!label || !label.n) continue;
      const range = /^–(\d{1,2}) /.exec(label.rest);
      if (range) r.x += 0.028;
      C.push({ ...label, last: range ? Number(range[1]) : label.n, x: r.x, bold: r.bold, k: r.k, page: i, w: WEIGHT[label.style], marks: 0,
        y: r.y0, head: label.style === "plain" && HEAD.test(r.t) && r.t.length < 90 });
    }
    return { usable: !!found, cover, rows: body, bottom, totals: [], parts: [] };
  });
  const bars = barNumbers(out);
  if (bars) { readBarPages(out, bars); return out; }
  // "Question 7" alone at the very top of a page, above a differently numbered item, is a running head.
  C = C.filter((c, j) => !(c.style === "word" && c.y < 0.1 && !c.rest && C[j + 1]?.page === c.page && C[j + 1].style === "plain"));
  const all = out.flatMap(page => page.rows);
  C.forEach((c, j) => {
    const end = j + 1 < C.length ? C[j + 1].k : all.length;
    c.marks = all.slice(c.k, Math.min(end, c.k + 25)).some(r => MARKS.test(r.t)) ? 1 : 0;
  });
  // Mirrored margins: odd and even pages can sit a few percent apart.
  const margin = [0, 1].map(parity => {
    const mode = mostCommon(out.filter((_, i) => i % 2 === parity).flatMap(page => page.rows.map(r => Math.round(r.x * 200))));
    return mode && mode[1] >= 5 ? mode[0] / 200 : null;
  });
  let main = pickNumbers(C);
  if (margin[0] !== null && margin[1] !== null) {
    const shift = margin[1] - margin[0];
    if (Math.abs(shift) > 0.012 && Math.abs(shift) < 0.06) {
      // Keep the shift only when it recovers more of the numbering.
      const shifted = C.map(c => ({ ...c, x: c.x - shift * (c.page % 2) }));
      const other = pickNumbers(shifted);
      if (other.length > main.length) { main = other; C = shifted; }
    }
  }
  main = stitch(main, C);
  // "2 Calculus [36 marks]" headings are the questions, lists restarting under them their parts.
  const heads = C.filter(c => c.head);
  const sequence = chain(heads)[1];
  let sections = new Map<number, Candidate>();
  if (sequence.length && (sequence.length >= 2 || sequence[0].n === 1) && sequence.every((c, i) => !i || c.n === sequence[i - 1].n + 1)) {
    sequence.forEach((head, i) => {
      const end = sequence[i + 1]?.k ?? all.length;
      let n = 0;
      for (const c of C) if (head.k < c.k && c.k < end && c.style === "plain" && !c.head && c.n === n + 1) { sections.set(c.k, c); n++; }
    });
    if (sections.size >= 2) main = sequence;
    else sections = new Map();
  }
  const top = new Map(main.map(c => [c.k, c]));
  // Numbered items indented under a question are sub-questions only if they carry marks.
  let kids = sections;
  if (!sections.size && main.length) {
    const px = main.reduce((sum, c) => sum + c.x, 0) / main.length;
    kids = new Map();
    for (let i = 0; i < main.length; i++) {
      const end = main[i + 1]?.k ?? all.length;
      const run: Candidate[] = [];
      for (const c of C) if (main[i].k < c.k && c.k < end && c.style === "plain" && c.x > px + 0.012 && c.x < px + 0.08 && c.n === run.length + 1) run.push(c);
      if (run.length >= 2 && run.reduce((sum, c) => sum + c.marks, 0) >= 0.7 * run.length) for (const c of run) kids.set(c.k, c);
    }
  }
  // Only in marked papers: elsewhere such lists are proof lines and the like.
  const items = all.filter(r => MARKS.test(r.t)).length >= 3 ? numberedItems(all, top) : new Map<number, string>();

  let stack: Level[] = [];
  const decimals = new Map<string, number>();
  let inlineSecond = "";
  const depthOf = (kind: Kind) => stack.findIndex(q => q[0] === kind);
  /** Puts a level on the stack in place of its kind and everything below. */
  const push = (kind: Kind, value: string) => {
    const at = depthOf(kind);
    stack = [...(at < 0 ? stack : stack.slice(0, at)), [kind, value]];
  };
  const head = () => JSON.stringify(stack.slice(0, 1));
  for (const page of out) {
    const { parts, totals } = page;
    const add = (r: Row, x?: number) => parts.push({ stack, path: stack.map(q => q[1]).join("."), depth: stack.length, s: r.y0, e: page.bottom, col: r.col, ...x !== undefined && { x } });
    for (const r of page.rows) {
      let t = r.t.trim(), isNew = false;
      let m: RegExpExecArray | null;
      if (CONT.test(t)) {
        // "15. (continued)" prints the number again, so the question is on this page too.
        m = /^(\d{1,2})\s*[.)]?\s*\(?\s*continued/i.exec(t);
        if (m && r.x < 0.2) { stack = [["num", m[1]]]; add(r); }
        continue;
      }
      if (/(^\W*|[[(]\s*)Total(\s+for\s+Question\s*\d+)?\b.*marks?/i.test(t)) { totals.push({ y0: r.y0, y1: r.y1, col: r.col }); continue; }
      const c = top.get(r.k);
      if (c) {
        let v = c.pre + c.n;
        if (stack[0]?.[0] === "num" && stack[0][1] === v) stack = c.rest.startsWith("(") ? stack : stack.slice(0, 1);
        else { stack = [["num", v]]; isNew = true; }
        t = c.rest;
        const range = /^–(\d{1,2}) /.exec(t);
        if (range) { v += `.${range[1]}`; stack = [["num", v]]; isNew = true; t = t.slice(range[0].length); }
        m = /^\.(\d{1,2}|\?)\s*/.exec(t);
        if (m) {
          const decimal = m[1] === "?" ? String((decimals.get(v) ?? 0) + 1) : m[1];
          decimals.set(v, Number(decimal));
          stack = [...stack.slice(0, 1), ["dec", decimal]]; isNew = true; t = t.slice(m[0].length);
        }
      } else if (items.has(r.k) && !/^\(?[a-h][.)]/.test(t) && depthOf("alpha") >= 0) {
        push("item", items.get(r.k)!); add(r);
        continue;
      } else if (kids.has(r.k)) {
        const kid = kids.get(r.k)!;
        stack = [...stack.slice(0, 1), ["dec", String(kid.n)]]; isNew = true; t = kid.rest;
      } else if (stack.length) {
        // "10 (b) (ii)" repeats the current number before the part letter.
        const label = numberLabel(t, r.x);
        if (label && label.pre + label.n === stack[0][1] && label.rest.startsWith("(")) t = label.rest;
      }
      if (isNew) add(r);
      const row = rowOfParts(t); // "a) ... b) ... c) ..." across one line
      if (row && stack.length && r.x < 0.6 && !(r.x < 0.3 && stack.slice(1).some(q => q[0] === "alpha"))) {
        const base = stack.filter(q => q[0] !== "alpha" && q[0] !== "roman" && q[0] !== "item");
        for (const v of row) { stack = [...base, ["alpha", v]]; add(r); }
        continue;
      }
      if (/\(ii\)\s/.test(t.slice(3)) && r.x < 0.3) inlineSecond = head();
      // "(i) .. (ii) .." run on in the stem, "(iii)" set below the lettered list.
      if (/^\((iii|iv|v)\)\s/.test(t) && r.x < 0.3 && stack.length && inlineSecond === head()
        && stack[1]?.[0] === "alpha" && !stack.some(q => q[0] === "roman" && q[1] === "ii")) stack = stack.slice(0, 1);
      if (r.x < 0.3) {
        const labels = subLabels(t, stack, !items.has(r.k));
        labels.forEach(([kind, value], j) => {
          // "10 (b) (ii)" after "10 (b) (i)" repeats (b); it is not a second (b).
          if (j + 1 < labels.length && stack.some(q => q[0] === kind && q[1] === value)) return;
          push(kind, value); add(r);
        });
        if (labels.length && items.has(r.k) && depthOf("alpha") >= 0) { stack = [...stack, ["item", items.get(r.k)!]]; add(r); }
        for (const [kind, value, x] of inlineLabels(r, stack)) if (depthOf(kind) >= 0) { push(kind, value); add(r, x); }
      }
    }
    parts.forEach((p, n) => {
      const next = parts.slice(n + 1).find(q => q.depth <= p.depth && (q.s > p.s + 0.005 || q.col !== p.col));
      let e = next && (next.col === p.col || (p.col === 0 && next.s > p.s + 0.005)) ? next.s : page.bottom;
      const total = totals.find(q => p.s < q.y0 && q.y0 < e && q.col === p.col);
      if (total) e = total.y1;
      p.e = e;
    });
  }
  return out;
}
