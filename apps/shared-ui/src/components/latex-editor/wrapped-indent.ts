import { Decoration, ViewPlugin, type EditorView, type ViewUpdate, type DecorationSet } from "@codemirror/view";
function indents(view: EditorView) {
  const ranges = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      const indentation = /^\s*/.exec(line.text)?.[0] ?? "";
      const columns = indentation.replace(/\t/g, "    ").length;
      if (columns) ranges.push(Decoration.line({ attributes: { style: `padding-left:calc(8px + ${columns}ch);text-indent:-${columns}ch` } }).range(line.from));
      pos = line.to + 1;
    }
  }
  return Decoration.set(ranges, true);
}
export const wrappedIndent = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = indents(view); }
  update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged) this.decorations = indents(update.view); }
}, { decorations: plugin => plugin.decorations });
