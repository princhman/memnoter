import * as Y from "yjs";

export const pdfInkColor = (color: string) => color === "primary" ? "var(--primary)" : color;

export type InkPoint = { x: number; y: number };
type MarkBase = { page: number; color: string };
export type PdfCanvasMarkInput = MarkBase & (
  | { kind: "ink"; points: InkPoint[]; width: number }
  // A text box without a width sizes itself; a resized one keeps a fraction of the page width.
  | { kind: "text"; x: number; y: number; body: string; width?: number }
);
export type PdfTextBoxPatch = { x?: number; y?: number; body?: string; width?: number | null };
export type PdfCanvasMark = PdfCanvasMarkInput & { id: string };
const roots = { ink: "pdfInk", text: "pdfTextBoxes" };
const deleted = "pdfCanvasDeletions";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100;
function point(v: unknown): v is InkPoint {
  return typeof v === "object" && v !== null && "x" in v && "y" in v && finite(v.x) && finite(v.y);
}
function parse(v: unknown): PdfCanvasMarkInput | null {
  if (typeof v !== "object" || !v || !("page" in v) || typeof v.page !== "number" || !Number.isSafeInteger(v.page) || v.page < 1 || !("color" in v) || typeof v.color !== "string" || !(v.color === "primary" || /^#[0-9a-f]{6}$/i.test(v.color)) || !("kind" in v)) return null;
  const base = { page: v.page, color: v.color };
  if (v.kind === "ink" && "points" in v && Array.isArray(v.points) && v.points.length > 0 && v.points.length <= 10000 && v.points.every(point) && "width" in v && finite(v.width) && v.width > 0 && v.width <= 0.1) return { ...base, kind: "ink", points: v.points.map(({ x, y }) => ({ x, y })), width: v.width };
  if (v.kind === "text" && point(v) && "body" in v && typeof v.body === "string" && v.body.length <= 20000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v.body)) {
    const text = { ...base, kind: "text" as const, x: v.x, y: v.y, body: v.body };
    if (!("width" in v) || v.width === undefined) return text;
    return finite(v.width) && v.width > 0 ? { ...text, width: v.width } : null;
  }
  return null;
}
function existing(doc: Y.Doc, key: string) {
  if (!doc.share.has(key)) return undefined;
  try { return doc.getMap<unknown>(key); } catch { return undefined; }
}
export function readPdfCanvasMarks(doc: Y.Doc): PdfCanvasMark[] {
  const result: PdfCanvasMark[] = [];
  for (const [kind, root] of Object.entries(roots)) existing(doc, root)?.forEach((value, id) => {
    if (!uuid.test(id) || existing(doc, deleted)?.has(id) || !(value instanceof Y.Map)) return;
    const mark = parse(value.toJSON());
    if (mark?.kind === kind) result.push({ ...mark, id });
  });
  return result.sort((a, b) => a.id.localeCompare(b.id));
}
export function createPdfCanvasMark(doc: Y.Doc, input: PdfCanvasMarkInput) {
  const mark = parse(input);
  if (!mark) throw new TypeError("Invalid PDF ink or text box");
  const id = crypto.randomUUID();
  doc.transact(() => {
    const entry = new Y.Map<unknown>();
    for (const [key, value] of Object.entries(mark)) entry.set(key, value);
    doc.getMap(roots[mark.kind]).set(id, entry);
  });
  return id;
}
export function updatePdfTextBox(doc: Y.Doc, id: string, patch: PdfTextBoxPatch) {
  const old = readPdfCanvasMarks(doc).find(mark => mark.id === id);
  if (!old || old.kind !== "text") return;
  // A null width returns the box to sizing itself.
  if (!parse({ ...old, ...patch, width: patch.width === null ? undefined : patch.width ?? old.width })) throw new TypeError("Invalid PDF text box");
  const entry = existing(doc, roots.text)?.get(id);
  if (entry instanceof Y.Map) doc.transact(() => { for (const [key, value] of Object.entries(patch)) if (value === null) entry.delete(key); else entry.set(key, value); });
}
export function removePdfCanvasMark(doc: Y.Doc, id: string) {
  if (!uuid.test(id)) throw new TypeError("Invalid PDF mark UUID");
  doc.getMap(deleted).set(id, true);
}

// Radial reduction bounds a long gesture before one durable CRDT write.
export function simplifyInk(points: readonly InkPoint[], tolerance = 0.001): InkPoint[] {
  const result: InkPoint[] = [];
  for (const p of points) {
    const last = result[result.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= tolerance) result.push(p);
  }
  const end = points[points.length - 1];
  if (end && result[result.length - 1] !== end) result.push(end);
  if (result.length <= 10000) return result;
  return simplifyInk(result, tolerance * 2);
}
