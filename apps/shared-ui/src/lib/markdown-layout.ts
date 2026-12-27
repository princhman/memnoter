import type { JSONContent } from "@tiptap/core";

const alignment = (value: unknown) => value === "right" || value === "center" || value === "left" ? value : undefined;
const size = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

// Optional presentation attributes live alongside ordinary Markdown. Renderers
// can ignore the comments and still display every cell, formula, or image.
export function layoutComment(kind: "image" | "table", attrs: object) {
  return `<!--memnoter:${kind}:${JSON.stringify(attrs).replace(/-/g, "\\u002d").replace(/</g, "\\u003c")}-->`;
}

export function readLayout(kind: "image" | "table", source: string): unknown {
  const prefix = `<!--memnoter:${kind}:`;
  const value = source.trim();
  if (!value.startsWith(prefix) || !value.endsWith("-->")) return undefined;
  try { return JSON.parse(value.slice(prefix.length, -3)); }
  catch { return undefined; }
}

export function imageLayout(value: unknown) {
  if (!value || typeof value !== "object") return {};
  const attrs = value as Record<string, unknown>;
  return {
    ...(size(attrs.width) ? { width: attrs.width } : {}),
    ...(size(attrs.height) ? { height: attrs.height } : {}),
    ...(typeof attrs.caption === "string" && attrs.caption ? { caption: attrs.caption } : {}),
    ...(attrs.captionAlign === "left" || attrs.captionAlign === "right" ? { captionAlign: attrs.captionAlign } : {}),
    ...(attrs.alignment === "center" || attrs.alignment === "right" ? { alignment: attrs.alignment } : {}),
    ...(attrs.wrap === true ? { wrap: true } : {}),
    ...(attrs.adaptive === true ? { adaptive: true } : {}),
  };
}

type CellLayout = { column: number; colspan?: number; rowspan?: number; colwidth?: number[]; header?: boolean };
type RowLayout = { height?: number; cells: CellLayout[] };

export function exportTable(node: JSONContent, renderCell: (cell: JSONContent) => string) {
  let customized = false;
  const covered: number[] = [];
  const layout: RowLayout[] = [];
  const rows = (node.content ?? []).map((row, rowIndex) => {
    const cells: string[] = [];
    const rowLayout: RowLayout = { height: size(row.attrs?.height), cells: [] };
    if (rowLayout.height) customized = true;
    layout.push(rowLayout);
    let column = 0;
    for (const cell of row.content ?? []) {
      while (covered[column] > rowIndex) column++;
      const colspan = size(cell.attrs?.colspan) ?? 1;
      const rowspan = size(cell.attrs?.rowspan) ?? 1;
      const widths = cell.attrs?.colwidth;
      const colwidth = Array.isArray(widths) && widths.every(width => typeof width === "number" && width >= 0 && Number.isSafeInteger(width)) ? widths : undefined;
      const header = cell.type === "tableHeader";
      rowLayout.cells.push({ column, colspan, rowspan, colwidth, header });
      if (colspan !== 1 || rowspan !== 1 || colwidth || header !== (rowIndex === 0)) customized = true;
      cells[column] = renderCell(cell);
      for (let span = 0; span < colspan; span++) covered[column++] = rowIndex + rowspan;
    }
    return cells;
  });
  const width = covered.length;
  if (!rows.length || !width) return "";
  const row = (cells: string[]) => "| " + Array.from({ length: width }, (_, index) => cells[index] ?? "").join(" | ") + " |";
  const columns = node.content?.[0]?.content ?? [];
  const markers = Array.from({ length: width }, (_, index) => {
    switch (columns[index]?.attrs?.markdownAlign) {
      case "left": return ":---";
      case "right": return "---:";
      case "center": return ":---:";
      default: return "---";
    }
  });
  const [first, ...rest] = rows;
  const align = alignment(node.attrs?.alignment);
  const table = [row(first), row(markers), ...rest.map(row)].join("\n");
  return customized || align ? table + "\n\n" + layoutComment("table", { align, rows: layout }) : table;
}

export function restoreTableLayout(table: JSONContent, value: unknown) {
  const layout = value as { align?: unknown; rows?: RowLayout[] } | undefined;
  const rows = table.content ?? [];
  if (!Array.isArray(layout?.rows) || layout.rows.length !== rows.length) return false;
  const width = rows[0]?.content?.length ?? 0;
  const covered: number[] = [];
  const restored: JSONContent[] = [];
  for (const [index, row] of rows.entries()) {
    const spec = layout.rows[index];
    const cells = row.content ?? [];
    if (!Array.isArray(spec?.cells) || cells.length !== width) return false;
    const content: JSONContent[] = [];
    let column = 0;
    for (const cell of spec.cells) {
      while (covered[column] > index) column++;
      const colspan = size(cell?.colspan) ?? 1;
      const rowspan = size(cell?.rowspan) ?? 1;
      const colwidth = cell?.colwidth;
      if (cell?.column !== column || column + colspan > width || index + rowspan > rows.length ||
          (colwidth !== undefined && (!Array.isArray(colwidth) || colwidth.length !== colspan ||
            !colwidth.every(value => Number.isSafeInteger(value) && value >= 0)))) return false;
      const position = column;
      for (; column < position + colspan; column++) {
        if (covered[column] > index) return false;
        covered[column] = index + rowspan;
      }
      const original = cells[position];
      content.push({
        ...original, type: cell.header === true ? "tableHeader" : "tableCell",
        attrs: { ...original.attrs, colspan, rowspan, ...(colwidth ? { colwidth } : {}) },
      });
    }
    while (covered[column] > index) column++;
    if (column !== width) return false;
    // If another editor filled a span placeholder, keep its edits and preserve
    // the layout comment as source instead of consuming that cell.
    const starts = new Set(spec.cells.map(cell => cell.column));
    if (cells.some((cell, col) => !starts.has(col) && cell.content?.some(node => node.content?.length))) return false;
    restored.push({ ...row, ...(size(spec.height) ? { attrs: { height: spec.height } } : {}), content });
  }
  table.content = restored;
  if (alignment(layout.align)) table.attrs = { alignment: layout.align };
  return true;
}
