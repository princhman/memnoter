import type { DocxEditorRef } from "@stll/folio-react";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { proseDocToBlocks } from "@stll/folio-core/prosemirror/conversion/fromProseDoc";
import type { BlockContent, Paragraph } from "@stll/folio-core/types/document";

function paragraphs(blocks: readonly BlockContent[]): Paragraph[] {
  return blocks.flatMap(block => {
    if (block.type === "paragraph") return [block];
    if (block.type === "table") return block.rows.flatMap(row => row.cells.flatMap(cell => paragraphs(cell.content)));
    if (block.type === "blockSdt" || block.type === "blockCustomXml") return paragraphs(block.content);
    return [];
  });
}

const connected = new WeakSet<EditorView>();

// Folio's image overlays still submit projection transactions. Admit only
// image-attribute changes, through its canonical journal and OOXML converter.
export function connectImageTransactions(view: EditorView, current: () => DocxEditorRef | null) {
  if (connected.has(view)) return;
  connected.add(view);
  const dispatch = view.props.dispatchTransaction;
  view.setProps({ dispatchTransaction(transaction) {
    if (!transaction.docChanged) { dispatch?.call(view, transaction); return; }
    const ids = new Set<string>();
    let normalized = transaction.doc;
    transaction.doc.descendants((node, pos) => {
      if (node.type.name !== "image") return;
      const before = transaction.before.nodeAt(pos);
      if (!before || before.type.name !== "image" || before.eq(node)) return;
      const parent = transaction.before.resolve(pos).parent;
      const id: unknown = parent.attrs.paraId;
      if (typeof id !== "string") return;
      ids.add(id);
      normalized = normalized.replace(pos, pos + node.nodeSize, new Slice(Fragment.from(before), 0, 0));
    });
    if (!ids.size || !normalized.eq(transaction.before)) { dispatch?.call(view, transaction); return; }
    const ref = current();
    const model = ref?.getDocument();
    const engine = ref?.getEditor();
    if (!model || !engine) { dispatch?.call(view, transaction); return; }
    const previous = paragraphs(model.package.document.content);
    const next = paragraphs(proseDocToBlocks(transaction.doc, model.package.document.content, model.package.styles));
    const operations = [...ids].flatMap(id => {
      const old = previous.find(paragraph => paragraph.paraId === id);
      const updated = next.find(paragraph => paragraph.paraId === id);
      return old && updated ? [{ type: "replaceInline" as const, story: "main" as const, blockId: id, expected: old.content, content: updated.content }] : [];
    });
    if (operations.length !== ids.size) return;
    engine.applyCanonicalOperations(operations);
  } });
}
