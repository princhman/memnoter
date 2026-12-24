import { useMemo, useState } from "react";
import { textClipboardParagraphs, type PptxEditorInstance } from "@pptx-editor.dev/core";
import { BookMarked, Quote } from "lucide-react";
import { toast } from "sonner";
import { ToolButton } from "@/components/ui/tool-button";
import { ReferencePicker } from "@/components/reference-picker";
import { citationLabel, documentCitationStyle, formatBibliography, formatCitation, listReferences, useDocumentCitationStyle, useReferencesEnabled, type CitationStyle, type ModuleReference } from "@/lib/reference-adapter";
import { documentStyle, type DocumentCitations, type DocumentStyle } from "@/lib/document-style";
import type { CslItem } from "@/lib/references/index.ts";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Slides hold citations as plain text, which PowerPoint keeps as it is: an
// in-text citation in the chosen style at the caret, and a references slide
// for the works the deck cites.
function paste(editor: PptxEditorInstance, paragraphs: ReturnType<typeof textClipboardParagraphs>) {
  const result = editor.exec({ type: "pasteText", paragraphs });
  if (!result.ok) toast.error("Could not insert here");
  editor.focus();
  return result.ok;
}

// "[1]" on a slide cannot be traced back to its reference, so the deck records
// the references of each citation it holds (see document-style.ts). Numeric
// styles number by the order works were first cited.
function citedWorks(citations: DocumentCitations, references: ModuleReference[], style: CitationStyle) {
  const byId = new Map(references.map(reference => [reference.id, reference.csl]));
  const order: CslItem[] = [];
  const texts: string[] = [];
  for (const ids of citations) {
    const items = ids.map(id => byId.get(id));
    // A reference deleted from the library: its citation stays as it is.
    if (items.some(item => !item)) continue;
    texts.push(formatCitation(items as CslItem[], style, order));
    for (const item of items as CslItem[]) if (!order.some(other => other.id === item.id)) order.push(item);
  }
  return { order, texts };
}

/**
 * Gives the deck its own style (or Settings' for null) and rewrites the
 * citations it recorded, and a references slide for exactly those works, in
 * the new style. Returns whether a references slide was left unchanged.
 */
export async function restyleSlideCitations(editor: PptxEditorInstance, moduleId: string, own: DocumentStyle, next: CitationStyle | null) {
  const references = await listReferences(moduleId);
  const from = documentCitationStyle(own);
  own.set(next);
  const to = documentCitationStyle(own);
  if (from === to || !own.citations().length) return;
  const before = citedWorks(own.citations(), references, from);
  const after = citedWorks(own.citations(), references, to);
  const options = { matchCase: true, wholeWord: false };
  const pairs = before.texts.map((text, index) => [text, after.texts[index]] as const);
  // A references slide holds the entries in the style's own order, so it is
  // rewritten line by line, and only when every entry is found as it was made.
  const entries = formatBibliography(before.order, from);
  const restyled = formatBibliography(after.order, to);
  const slide = entries.length > 0 && entries.every(entry => editor.find.matches(entry, options).length);
  if (slide) pairs.push(...entries.map((entry, index) => [entry, restyled[index]] as const));
  // Longest first, through placeholders, so "[1]" never hits "[1], [2]" or an
  // entry, and a new text never matches an old one still to be replaced.
  const unique = [...new Map(pairs.filter(([old, text]) => old !== text).map(pair => [pair[0], pair[1]])).entries()].sort((a, b) => b[0].length - a[0].length);
  const marks = unique.map((_, index) => `\u2060memnoter-citation-${index}\u2060`);
  unique.forEach(([old], index) => { if (editor.find.matches(old, options).length) editor.find.replaceAll(old, marks[index], options); });
  unique.forEach(([, text], index) => { if (editor.find.matches(marks[index], options).length) editor.find.replaceAll(marks[index], text, options); });
  if (!slide && editor.find.matches("References", options).length) toast.message("Citations updated. Make a new references slide for the new style");
}

/** The toolbar owns the picker: the compact insert menu closes before it opens. */
export function usePresentationCitations(editor: PptxEditorInstance, moduleId: string | null, own?: DocumentStyle) {
  const enabled = useReferencesEnabled();
  const style = useDocumentCitationStyle(own);
  const [picking, setPicking] = useState(false);
  const fallback = useMemo(() => documentStyle(), []);
  const deck = own ?? fallback;
  if (!enabled || !moduleId) return null;
  const insert = async (picked: ModuleReference[]) => {
    setPicking(false);
    const style = documentCitationStyle(deck);
    const { order } = citedWorks(deck.citations(), await listReferences(moduleId), style);
    const text = formatCitation(picked.map(reference => reference.csl), style, order);
    if (paste(editor, textClipboardParagraphs({ text }))) deck.cite(picked.map(reference => reference.id));
  };
  return {
    moduleId, own: deck, pick: () => setPicking(true),
    picker: picking && <ReferencePicker moduleId={moduleId} style={style} onClose={() => { setPicking(false); editor.focus(); }} onInsert={picked => { void insert(picked); }} />,
  };
}

export function PresentationCitationTools({ editor, citations, disabled, close }: { editor: PptxEditorInstance; citations: ReturnType<typeof usePresentationCitations>; disabled: boolean; close?: () => void }) {
  if (!citations) return null;
  const { moduleId } = citations;
  const referencesSlide = async () => {
    close?.();
    const references = await listReferences(moduleId);
    const style = documentCitationStyle(citations.own);
    const { order } = citedWorks(citations.own.citations(), references, style);
    // Plus works cited before the deck recorded its citations, found by label.
    const inDeck = references.filter(reference => !order.some(item => item.id === reference.id) && editor.find.matches(citationLabel(reference.csl, style), { matchCase: true, wholeWord: false }).length);
    const cited = [...order, ...inDeck.map(reference => reference.csl)];
    if (!cited.length) { toast.message("Cite a reference on a slide first"); return; }
    // A blank slide at the end, holding one text box over most of it.
    const before = editor.snapshot();
    editor.goToSlide(before.slides.length - 1);
    const blank = before.layouts?.find(layout => /^blank$/i.test(layout.name ?? "")) ?? before.layouts?.find(layout => /title only/i.test(layout.name ?? ""));
    if (!editor.exec(blank ? { type: "addSlide", layoutId: blank.id } : { type: "addSlide" }).ok) return;
    const entries = formatBibliography(cited, style);
    paste(editor, textClipboardParagraphs({ html: `<p><b>References</b></p>${entries.map(entry => `<p>${escape(entry)}</p>`).join("")}`, text: ["References", ...entries].join("\n") }));
    const { selection, slideWidth: width, slideHeight: height } = editor.snapshot();
    const nodeId = selection.kind === "text" ? selection.nodeId : selection.kind === "shapes" ? selection.nodeIds[0] : undefined;
    if (nodeId) editor.exec({ type: "setTransform", nodeId, x: Math.round(width * 0.07), y: Math.round(height * 0.08), cx: Math.round(width * 0.86), cy: Math.round(height * 0.84), rot: 0 });
  };
  return <>
    <ToolButton label="Citation" disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => { close?.(); citations.pick(); }}><Quote /></ToolButton>
    <ToolButton label="References slide" disabled={disabled} onClick={() => { void referencesSlide(); }}><BookMarked /></ToolButton>
  </>;
}
