import { EditorView, Decoration, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
function matches(view: EditorView): DecorationSet {
  const { head, empty } = view.state.selection.main;
  if (!empty) return Decoration.none;
  const line = view.state.doc.lineAt(head);
  const token = [...line.text.matchAll(/\\(begin|end)\{([^}]+)\}/g)].find(match => line.from + match.index + match[0].indexOf("{") + 1 <= head && head <= line.from + match.index + match[0].indexOf("{") + 1 + match[2].length);
  if (!token) return Decoration.none;
  const from = line.from + token.index, forward = token[1] === "begin", source = view.state.doc.toString();
  const tokens = [...source.matchAll(/\\(begin|end)\{([^}]+)\}/g)].filter(match => match[2] === token[2] && (forward ? match.index > from : match.index < from));
  if (!forward) tokens.reverse();
  let depth = 1;
  for (const other of tokens) {
    depth += other[1] === token[1] ? 1 : -1;
    if (depth) continue;
    const mark = Decoration.mark({ class: "cm-matchingEnvironment" });
    return Decoration.set([mark.range(from + token[0].indexOf("{") + 1, from + token[0].indexOf("{") + 1 + token[2].length), mark.range(other.index + other[0].indexOf("{") + 1, other.index + other[0].indexOf("{") + 1 + other[2].length)], true);
  }
  return Decoration.none;
}
export const environmentMatching = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = matches(view); }
  update(update: ViewUpdate) { if (update.docChanged || update.selectionSet) this.decorations = matches(update.view); }
}, { decorations: plugin => plugin.decorations });
