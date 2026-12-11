import { useState } from "react";
import type { DocxEditorRef } from "@stll/folio-react";
import type { Paragraph, StyleDefinitions } from "@stll/folio-core/types/document";
import { BUILT_IN_STYLE_NAME, createBuiltInStyleIndex } from "@stll/folio-core/docx/builtInStyles";
import { visitDocxParagraphs } from "@stll/folio-core/docx/paragraphTraversal";
import { getTableContext } from "@stll/folio-core/prosemirror";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { CaptionLabel } from "@/lib/word-caption-fields";
import { toast } from "sonner";

type Position = "above" | "below";
type Target = { blockId: string; table: boolean; engine: NonNullable<ReturnType<DocxEditorRef["getEditor"]>> };

export function captionTarget(instance: DocxEditorRef | null, tablePos?: number): Target | null {
  const engine = instance?.getEditor();
  const view = engine?.getView();
  if (!engine || !view || view !== instance?.getEditorRef()?.getActiveView()) return null;
  const state = view.state;
  const pos = tablePos ?? (state.selection.$from.nodeAfter?.type.name === "image" ? undefined : getTableContext(state).tablePos);
  if (pos === undefined) {
    const blockId: unknown = state.selection.$from.parent.attrs.paraId;
    return typeof blockId === "string" ? { blockId, table: false, engine } : null;
  }
  const table = state.doc.nodeAt(pos);
  if (table?.type.name !== "table") return null;
  let blockId: string | undefined;
  table.descendants(node => {
    if (node.type.name === "table") return false;
    if (!blockId && typeof node.attrs.paraId === "string") blockId = node.attrs.paraId;
    return !blockId;
  });
  return blockId ? { blockId, table: true, engine } : null;
}

function insertCaption(instance: DocxEditorRef | null, target: Target, label: CaptionLabel, position: Position, text: string) {
  const { engine, blockId, table } = target;
  const model = instance?.getEditor() === engine ? instance.getDocument() : null;
  if (!model) return false;
  const pkg = model.package;
  const ids = new Set<string>();
  visitDocxParagraphs({ ...pkg, documentBody: pkg.document }, paragraph => {
    if (paragraph.paraId) ids.add(paragraph.paraId.toUpperCase());
  });
  for (const comment of pkg.document.comments ?? []) {
    visitDocxParagraphs({ documentBody: { ...pkg.document, content: comment.content } }, paragraph => {
      if (paragraph.paraId) ids.add(paragraph.paraId.toUpperCase());
    });
  }
  let number = 1;
  const hex = () => number.toString(16).toUpperCase().padStart(8, "0");
  while (ids.has(hex())) number++;
  const paraId = hex();
  const styles = createBuiltInStyleIndex(pkg.styles?.styles ?? [], pkg.styles?.docDefaults);
  const existing = styles.styleIdForBuiltInName(BUILT_IN_STYLE_NAME.caption);
  let styleId = existing ?? "Caption";
  while (!existing && pkg.styles?.styles.some(style => style.styleId.toLowerCase() === styleId.toLowerCase())) styleId += "_";
  const instruction = `SEQ ${label}`;
  const caption: Paragraph = {
    type: "paragraph", paraId, formatting: { styleId }, content: [
      { type: "run", content: [{ type: "text", text: `${label} ` }] },
      { type: "complexField", instruction, fieldType: "SEQ",
        fieldCode: [{ type: "run", content: [{ type: "instrText", text: instruction }] }],
        fieldResult: [{ type: "run", content: [{ type: "text", text: "1" }] }] },
      ...(text ? [{ type: "run" as const, content: [{ type: "text" as const, text: `: ${text}` }] }] : []),
    ],
  };
  const operations: Parameters<typeof engine.applyCanonicalOperations>[0][number][] = [];
  if (!existing) {
    const part = <Key extends "styles" | "numbering" | "relationships" | "media">(key: Key) => {
      const value = pkg[key];
      return value !== undefined ? { type: "present" as const, value } :
        { type: Object.hasOwn(pkg, key) ? "undefined" as const : "omitted" as const };
    };
    const next: StyleDefinitions = { ...pkg.styles, styles: [...pkg.styles?.styles ?? [], {
      type: "paragraph", styleId, name: "Caption", basedOn: styles.styleIdForBuiltInName(BUILT_IN_STYLE_NAME.normal),
      pPr: { spaceBefore: 120, spaceAfter: 120 }, rPr: { italic: true, fontSize: 18 },
    }] };
    const relationships = part("relationships").type;
    const media = part("media").type;
    operations.unshift({ type: "setPackageResources", expected: { styles: part("styles"), numbering: part("numbering") },
      resources: { styles: { type: "present", value: next }, numbering: part("numbering") },
      relationships: { expected: relationships, next: relationships, entries: [] },
      media: { expected: media, next: media, entries: [] } });
  }
  operations.push({ type: "insertBlocks", story: "main", blocks: [caption], at: {
    blockId, type: table ? position === "above" ? "beforeTable" : "afterTable" : position === "above" ? "before" : "after",
  } });
  return engine.applyCanonicalOperations(operations);
}

export function CaptionDialog({ instance, target, close }: { instance: DocxEditorRef | null; target: Target; close: () => void }) {
  const [label, setLabel] = useState<CaptionLabel>(target.table ? "Table" : "Figure");
  const [position, setPosition] = useState<Position>(target.table ? "above" : "below");
  const [text, setText] = useState("");
  const selectClass = "form-menu-select h-8 rounded-md bg-muted px-2 text-sm";
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent>
      <DialogHeader><DialogTitle>Insert caption</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => {
        event.preventDefault();
        if (insertCaption(instance, target, label, position, text.trim())) close();
        else toast.error("Couldn’t insert the caption here.");
      }}>
        <label className="grid gap-1.5 text-sm">Caption text<Input autoFocus value={text} onChange={event => setText(event.target.value)} /></label>
        <div className="grid grid-cols-2 gap-4">
          <label className="grid gap-1.5 text-sm">Label<select className={selectClass} value={label} onChange={event => {
            const next = event.target.value === "Table" ? "Table" : "Figure";
            setLabel(next);
            setPosition(next === "Table" ? "above" : "below");
          }}><option>Figure</option><option>Table</option></select></label>
          <label className="grid gap-1.5 text-sm">Position<select className={selectClass} value={position} onChange={event => setPosition(event.target.value === "above" ? "above" : "below")}><option value="above">Above</option><option value="below">Below</option></select></label>
        </div>
        <DialogFooter><Button type="button" variant="outline" onClick={close}>Cancel</Button><Button type="submit">Insert</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
