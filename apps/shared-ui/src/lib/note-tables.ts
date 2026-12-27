import { Table, TableRow, TableHeader, TableCell, TableView } from "@tiptap/extension-table";
import type { Node } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { tableResizing } from "./table-resizing";

// Paragraphs retain flashcard identities and allow all inline content, including
// math and inline images. Block images are also supported. Keeping headings,
// lists and nested tables out avoids introducing sections inside a cell.
const cellContent = "(paragraph | image)+";

// Preserve the usual minimum for untouched tables, while saved widths can be
// as narrow as 48px. Upstream TableView clamps every column to cellMinWidth.
function cellMinimum(node: Node) {
  let resized = false;
  node.firstChild?.forEach(cell => { if (cell.attrs.colwidth) resized = true; });
  return resized ? 48 : 112;
}
class NoteTableView extends TableView {
  constructor(node: Node, _minimum: number, view?: EditorView, attributes = {}) {
    super(node, cellMinimum(node), view, attributes);
    this.sizeColumns();
  }
  private sizeColumns() {
    this.table.style.marginLeft = "";
    this.table.style.marginRight = "";
    this.table.dataset.align = this.node.attrs.alignment ?? "left";
    if (cellMinimum(this.node) !== 48) {
      for (const col of this.colgroup.children) {
        if (col instanceof HTMLElement) { col.style.width = ""; col.style.minWidth = "112px"; }
      }
      return;
    }
    let total = 0, column = 0;
    this.node.firstChild?.forEach(cell => {
      for (let i = 0; i < cell.attrs.colspan; i++, column++) {
        const width = Math.max(48, cell.attrs.colwidth?.[i] || 112);
        const col = this.colgroup.children[column];
        if (col instanceof HTMLElement) { col.style.width = `${width}px`; col.style.minWidth = ""; }
        total += width;
      }
    });
    this.table.style.width = `${total}px`;
    this.table.style.minWidth = "";
  }
  update(node: Node) {
    this.cellMinWidth = cellMinimum(node);
    const updated = super.update(node);
    if (updated) this.sizeColumns();
    return updated;
  }
}

export const NoteTables = [
  Table.extend({
    addAttributes() {
      return { ...this.parent?.(), alignment: {
        default: null,
        parseHTML: element => ["center", "right"].includes(element.getAttribute("data-align") ?? "") ? element.getAttribute("data-align") : null,
        renderHTML: attributes => attributes.alignment ? { "data-align": attributes.alignment } : {},
      } };
    },
    addProseMirrorPlugins() {
      return [tableResizing(), ...(this.parent?.() ?? [])];
    },
  }).configure({ resizable: false, renderWrapper: true, cellMinWidth: 112, View: NoteTableView }),
  TableRow.extend({
    addAttributes() {
      return { ...this.parent?.(), height: {
        default: null,
        parseHTML: element => {
          const height = element.style.height;
          return height.endsWith("px") ? Math.round(parseFloat(height)) || null : null;
        },
        renderHTML: attributes => attributes.height ? { style: `height: ${attributes.height}px` } : {},
      } };
    },
  }),
  TableHeader.extend({ content: cellContent }),
  TableCell.extend({ content: cellContent }),
];
