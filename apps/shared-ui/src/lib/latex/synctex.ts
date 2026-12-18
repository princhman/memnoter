/** Source/PDF navigation over uncompressed SyncTeX, for compilers that run in
 * the web view. It follows the desktop map in memnoter-latex: points are PDF
 * points from the page's top left, and lines are 1-based project lines.
 */
export interface SyncPoint { page: number; rect: [number, number, number, number] }
export interface SourceLocation { file: string; line: number }
/** Forward (source to PDF) and inverse (PDF to source) lookups for the shown PDF. */
export interface SourceNavigation {
  forward(file: string, line: number): Promise<SyncPoint | null>;
  inverse(page: number, x: number, y: number): Promise<SourceLocation | null>;
}

// TeX's scaled points per PDF point (65536 sp/pt × 72.27 pt/in ÷ 72 bp/in).
const SP_PER_BP = 65781.76;
const LIMIT = 64 * 1024 * 1024;

/** Maps an engine input path to a project file, or null for TeX Live files. */
function projectPath(path: string, allowed: ReadonlySet<string>): string | null {
  const parts: string[] = [];
  for (const part of path.replace(/^\/project\//, "").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  const name = parts.join("/");
  return allowed.has(name) ? name : null;
}

export class SyncTexMap {
  // Struct-of-arrays: a long document has hundreds of thousands of records.
  private readonly lines: number[] = [];
  private readonly sources: string[] = [];
  private readonly recordPages: number[] = [];
  private readonly rects: number[] = [];
  private readonly kinds: string[] = [];
  private readonly byFile = new Map<string, { lines: number[]; first: Map<number, number> }>();
  private readonly byPage = new Map<number, number[]>();

  static parse(text: string, files: Iterable<string>): SyncTexMap {
    if (text.length > LIMIT) throw new Error("SyncTeX exceeds limit");
    if (!text.startsWith("SyncTeX Version:1")) throw new Error("Unsupported SyncTeX version");
    const allowed = new Set(files), map = new SyncTexMap(), inputs = new Map<string, string>();
    const boxes: [number, number][] = [];
    let page = 0, unit = 1, magnification = 1000, xOffset = 0, yOffset = 0;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("Input:")) {
        const value = line.slice(6), colon = value.indexOf(":");
        const file = colon > 0 ? projectPath(value.slice(colon + 1), allowed) : null;
        if (file) inputs.set(value.slice(0, colon), file);
        continue;
      }
      if (line.startsWith("Unit:")) { unit = Number(line.slice(5)); continue; }
      if (line.startsWith("Magnification:")) { magnification = Number(line.slice(14)); continue; }
      if (line.startsWith("X Offset:")) { xOffset = Number(line.slice(9)); continue; }
      if (line.startsWith("Y Offset:")) { yOffset = Number(line.slice(9)); continue; }
      if (line.startsWith("{")) { page = Number.parseInt(line.slice(1), 10) || 0; boxes.length = 0; continue; }
      if (line.startsWith("}")) { page = 0; continue; }
      if (page === 0) continue;
      if (line === ")" || line === "]") { boxes.pop(); continue; }
      const kind = line[0];
      if (!kind || !"[(vhkg$x".includes(kind)) continue;
      const numbers = line.slice(1).split(/[:,]/);
      if (numbers.length < 4) continue;
      const sourceLine = Number(numbers[1]);
      const values = numbers.slice(2).map(Number);
      if (!Number.isFinite(sourceLine) || values.some(value => !Number.isFinite(value))) continue;
      const [parentHeight, parentDepth] = boxes[boxes.length - 1] ?? [655360, 0];
      const width = Math.abs(values[2] ?? 131563.52);
      // Boxes state their own size, even when it is zero (a display's empty
      // spacing box). Only glyph, glue and kern records take the enclosing
      // line's size; giving a box its page's height would cover the page.
      const box = "[(vh".includes(kind);
      const height = box ? values[3] ?? 0 : parentHeight;
      const depth = box ? values[4] ?? 0 : parentDepth;
      if (kind === "[" || kind === "(") boxes.push([height, depth]);
      if (kind === "[") continue;
      const file = inputs.get(numbers[0]);
      if (!file) continue;
      const scale = unit * magnification / 1000 / SP_PER_BP;
      const rect = [(values[0] + xOffset) * scale, (values[1] - height + yOffset) * scale, width * scale, Math.abs(height + depth) * scale];
      if (!rect.every(Number.isFinite)) continue;
      map.add(file, sourceLine, page, rect, kind);
    }
    for (const entry of map.byFile.values()) entry.lines = [...entry.first.keys()].sort((a, b) => a - b);
    return map;
  }

  private add(file: string, line: number, page: number, rect: number[], kind: string) {
    const index = this.lines.length;
    this.lines.push(line); this.sources.push(file); this.recordPages.push(page); this.rects.push(...rect); this.kinds.push(kind);
    let entry = this.byFile.get(file);
    if (!entry) this.byFile.set(file, entry = { lines: [], first: new Map() });
    // Prefer the line's first box with height: a display starts with an
    // empty spacing box that would mark a hairline above the equation.
    const first = entry.first.get(line);
    if (first === undefined || (this.rects[first * 4 + 3] === 0 && rect[3] > 0 && this.recordPages[first] === page)) entry.first.set(line, index);
    let records = this.byPage.get(page);
    if (!records) this.byPage.set(page, records = []);
    records.push(index);
  }

  private rect(index: number): [number, number, number, number] {
    const offset = index * 4;
    return [this.rects[offset], this.rects[offset + 1], this.rects[offset + 2], this.rects[offset + 3]];
  }

  /** The first visible box typeset from the nearest mapped line, preferring the line before on a tie. */
  forward(file: string, line: number): SyncPoint | null {
    const entry = this.byFile.get(file);
    if (!entry || !entry.lines.length) return null;
    let low = 0, high = entry.lines.length;
    while (low < high) { const middle = (low + high) >>> 1; if (entry.lines[middle] <= line) low = middle + 1; else high = middle; }
    const before = entry.lines[low - 1], after = entry.lines[before === line ? low - 1 : low];
    const nearest = before === undefined ? after : after === undefined ? before : line - before <= after - line ? before : after;
    const index = entry.first.get(nearest);
    return index === undefined ? null : { page: this.recordPages[index], rect: this.rect(index) };
  }

  /** The source of the text nearest to a point on the page. Within the
   * smallest box around the point, a glyph position or math record wins: a line's box can carry the line where its paragraph ended, not the
   * tapped word's. Kerns and glue can carry the previous line, so never them. */
  inverse(page: number, x: number, y: number): SourceLocation | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const records = this.byPage.get(page) ?? [];
    const distance = (index: number) => {
      const offset = index * 4, left = this.rects[offset], top = this.rects[offset + 1];
      const dx = Math.max(left - x, 0, x - left - this.rects[offset + 2]), dy = Math.max(top - y, 0, y - top - this.rects[offset + 3]);
      return dx * dx + dy * dy;
    };
    const area = (index: number) => this.rects[index * 4 + 2] * this.rects[index * 4 + 3];
    let best = -1, bestDistance = Infinity, bestArea = Infinity;
    for (const index of records) {
      const value = distance(index), size = area(index);
      if (value < bestDistance || (value === bestDistance && size < bestArea)) { best = index; bestDistance = value; bestArea = size; }
    }
    if (best >= 0 && "[(vh".includes(this.kinds[best])) {
      const [left, top, width, height] = this.rect(best);
      // pdfTeX writes a word's record where the word ends, so the tapped word
      // is the nearest record at or after the point; then any nearest record.
      let leaf = -1, leafDistance = Infinity, after = -1, afterDistance = Infinity;
      for (const index of records) {
        if (this.kinds[index] !== "x" && this.kinds[index] !== "$") continue;
        const offset = index * 4, centerX = this.rects[offset] + this.rects[offset + 2] / 2, centerY = this.rects[offset + 1] + this.rects[offset + 3] / 2;
        if (centerX < left || centerX > left + width || centerY < top || centerY > top + height) continue;
        const value = distance(index);
        if (value < leafDistance) { leaf = index; leafDistance = value; }
        if (this.rects[offset] + this.rects[offset + 2] >= x && value < afterDistance) { after = index; afterDistance = value; }
      }
      if (after >= 0) best = after;
      else if (leaf >= 0) best = leaf;
    }
    return best < 0 ? null : { file: this.sources[best], line: this.lines[best] };
  }
}
