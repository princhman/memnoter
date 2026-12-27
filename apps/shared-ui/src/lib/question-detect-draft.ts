// Turns detected labels into the question tree to review, with the page regions
// each question and part would be cropped from.
import type { DetectedLabel, DetectedPage, Row } from "./question-detect.ts";

export type CropBox = { pageIndex: number; rect: { x: number; y: number; width: number; height: number } };
/** `label` is the question's title or the part's own label; `boxes` are its own crops, without its parts'. */
export type DraftNode = { id: string; label: string; boxes: CropBox[]; children: DraftNode[] };

// Where the questions stop: what follows on a later page belongs to none of them.
const ENDS = /end of (questions|paper|the exam)|additional (page|answer|space)|extra (answer )?(space|page)|there are no( more)? questions|no questions (are )?(printed|set)|blank page|copyright|do not write on this page|acknowledg|^section [a-z0-9]\b|^answer (all|any|one|two|three) |^base your answers/i;
const BOILERPLATE = /continued|continues|turn over|leave blank|do not write|over ?page/i;
const PAD = 0.005;

const squash = (text: string) => text.replace(/\d+/g, "").trim();
const clamp = (value: number) => Math.min(1, Math.max(0, value));

function questionTitle(value: string) {
  const [, prefix = "", number] = /^(?:(stage|[a-h])\.)?(.*)$/.exec(value)!;
  if (prefix === "stage") return `Stage ${number}`;
  return prefix.toUpperCase() + number.replace(".", "–"); // one question numbered "71–72"
}

const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
/** Parts set out in columns are read across, (i) (iv) (ii) (v) (iii); they are listed in their own order. */
function inOrder(nodes: DraftNode[]) {
  const roman = nodes.every(node => ROMAN.includes(node.label));
  const letters = nodes.every(node => /^[a-h]$/.test(node.label));
  if (nodes.length < 2 || (!roman && !letters)) return nodes;
  const rank = (label: string) => roman ? ROMAN.indexOf(label) : label.charCodeAt(0);
  return [...nodes].sort((a, b) => rank(a.label) - rank(b.label));
}

export function draftQuestions(pages: DetectedPage[]): { questions: DraftNode[]; skipped: number } {
  // Running heads repeat across pages; they are never part of a question.
  const pagesWith = new Map<string, number>();
  for (const page of pages) for (const text of new Set(page.rows.map(r => squash(r.t)))) pagesWith.set(text, (pagesWith.get(text) ?? 0) + 1);
  const repeated = (row: Row) => (row.y0 < 0.15 || row.y0 > 0.85) && pages.length > 2 && pagesWith.get(squash(row.t))! > pages.length / 2;

  type Extent = [number, number];
  const widen = (extent: Extent | undefined, row: Row): Extent => extent
    ? [Math.min(extent[0], row.x + row.dx), Math.max(extent[1], row.x1)]
    : [row.x + row.dx, row.x1];
  let document: Extent | undefined;
  for (const page of pages) for (const row of page.rows) if (!repeated(row)) document = widen(document, row);

  const questions: DraftNode[] = [];
  let open: { key: string; node: DraftNode }[] = [];
  let serial = 0;
  const place = (label: DetectedLabel) => {
    let common = 0;
    while (common < open.length && common < label.stack.length && open[common].key === label.stack[common].join(":")) common++;
    open = open.slice(0, common);
    for (const [kind, value] of label.stack.slice(common)) {
      const node: DraftNode = { id: String(++serial), label: kind === "num" ? questionTitle(value) : value, boxes: [], children: [] };
      (open.length ? open[open.length - 1].node.children : questions).push(node);
      open.push({ key: `${kind}:${value}`, node });
    }
    return open[open.length - 1].node;
  };
  const addBox = (node: DraftNode, pageIndex: number, [left, right]: Extent, top: number, bottom: number) => {
    const x = clamp(left - 0.015), y = clamp(top), height = clamp(bottom) - y;
    const width = clamp(right + 0.015) - x;
    if (height < 0.008 || width <= 0) return;
    // A label read twice on a page must not crop the same lines twice.
    const same = node.boxes.find(({ pageIndex: p, rect: r }) => p === pageIndex && r.x === x && r.width === width && y <= r.y + r.height + 0.01 && r.y <= y + height + 0.01);
    if (!same) node.boxes.push({ pageIndex, rect: { x, y, width, height } });
    else {
      const end = Math.max(same.rect.y + same.rect.height, y + height);
      same.rect.y = Math.min(same.rect.y, y);
      same.rect.height = end - same.rect.y;
    }
  };

  // The question or part still running at the end of the previous page or column.
  let running: DraftNode | null = null;
  pages.forEach((page, pageIndex) => {
    if (!page.usable || page.cover) { running = null; return; }
    const columns = [...new Set([...page.rows.map(r => r.col), ...page.parts.map(p => p.col)])].sort();
    // A copyright line above the footer margin stays out of the crops.
    const floor = Math.min(page.bottom, ...page.rows.filter(r => r.y0 > 0.85 && (/©|copyright/i.test(r.t) || (r.y0 > 0.88 && repeated(r) && !/marks?/i.test(r.t)))).map(r => r.y0 - PAD));
    for (const col of columns) {
      const rows = page.rows.filter(r => r.col === col && !repeated(r));
      let own: Extent | undefined;
      for (const row of rows) own = widen(own, row);
      const extent = col === 0 ? document : own;
      if (!extent) continue;
      const labels = page.parts.filter(p => p.col === col);
      // Where to cut above a line: PAD clear of it, or halfway to the line before when they are set close.
      const above = (y: number) => {
        const before = Math.max(0, ...page.rows.filter(r => r.col === col && r.y0 < y - 0.002).map(r => r.y1));
        return y - Math.min(PAD, Math.max(0, (y - before) / 2));
      };

      // What precedes the first label here continues the question from before.
      let lead = rows.filter(r => !labels.length || r.y0 < labels[0].s - 0.002);
      let stop = labels.length ? above(labels[0].s) : floor;
      let ended = false;
      const end = lead.find(r => ENDS.test(r.t.trim()));
      if (end) { stop = Math.min(stop, above(end.y0)); ended = true; }
      const total = page.totals.find(t => t.col === col && t.y0 < stop);
      if (total) { stop = Math.min(stop, total.y1 + PAD); ended = true; }
      lead = lead.filter(r => r.y0 < stop);
      const substance = lead.filter(r => !BOILERPLATE.test(r.t)).reduce((sum, r) => sum + r.t.replace(/[^\p{L}\p{N}]/gu, "").length, 0);
      if (running && substance >= 20) {
        const head = Math.max(0.055, ...page.rows.filter(r => repeated(r) && r.y0 < 0.15).map(r => r.y1 + PAD));
        addBox(running, pageIndex, extent, head, stop);
      }
      if (ended) running = null;

      labels.forEach((label, n) => {
        const node = place(label);
        const later = labels.slice(n + 1);
        // "1 (a) Find" opens both on one row: the row is the part's, not the question's.
        const shared = later.some(q => q.s <= label.s + PAD && q.depth > label.depth);
        const next = later.find(q => q.s > label.s + PAD);
        const bottom = Math.min(label.e, next ? above(next.s) : floor);
        // Parts set out in columns share a row: each takes its own stretch of it.
        let across = extent;
        const beside = labels.filter(q => q !== label && Math.abs(q.s - label.s) <= PAD && q.depth === label.depth);
        if (beside.length) {
          const right = beside.map(q => q.x ?? -1).filter(x => x > (label.x ?? -1));
          across = [label.x ?? extent[0], right.length ? Math.min(...right) - 0.03 : extent[1]];
        }
        if (!shared) {
          // A bare "3." above its first part is a label, not a question to crop.
          const leadsToPart = !!next && next.depth > label.depth && bottom - label.s < 0.035;
          const inside = rows.filter(r => r.y0 >= label.s - 0.001 && r.y0 < bottom - 0.002);
          const words = inside.map(r => r.t).join("")
            .replace(/^\s*(question|exercise|problem|topic|stage|q)\.?/i, "").replace(/[^\p{L}\p{N}]/gu, "");
          // So is a lone "8. (continued)" at the top of a page.
          const header = bottom - label.s < 0.035 && inside.every(r => BOILERPLATE.test(r.t));
          if (!header && (!leadsToPart || words.length > 4)) addBox(node, pageIndex, across, above(label.s), bottom);
        }
        running = n === labels.length - 1 && label.e >= page.bottom - 0.001 ? node : null;
      });
    }
  });

  const prune = (nodes: DraftNode[]): DraftNode[] => nodes.flatMap(node => {
    node.children = inOrder(prune(node.children));
    return node.boxes.length || node.children.length ? [node] : [];
  });
  return { questions: prune(questions), skipped: pages.filter(p => !p.usable).length };
}
