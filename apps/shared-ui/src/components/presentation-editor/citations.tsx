import { useRef, useState } from "react";
import { textClipboardParagraphs, type PptxEditorInstance } from "@pptx-editor.dev/core";
import { BookMarked, Quote } from "lucide-react";
import { toast } from "sonner";
import { ToolButton } from "@/components/ui/tool-button";
import { ReferencePicker } from "@/components/reference-picker";
import { citationLabel, documentCitationStyle, formatBibliography, formatCitation, listReferences, useDocumentCitationStyle, useReferencesEnabled, type ModuleReference } from "@/lib/reference-adapter";
import type { DocumentStyle } from "@/lib/document-style";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Slides hold citations as plain text, which PowerPoint keeps as it is: an
// in-text citation in the chosen style at the caret, and a references slide
// for the works the deck cites.
function paste(editor: PptxEditorInstance, paragraphs: ReturnType<typeof textClipboardParagraphs>) {
  const result = editor.exec({ type: "pasteText", paragraphs });
  if (!result.ok) toast.error("Could not insert here");
  editor.focus();
}

/** The toolbar owns the picker: the compact insert menu closes before it opens. */
export function usePresentationCitations(editor: PptxEditorInstance, moduleId: string | null, own?: DocumentStyle) {
  const enabled = useReferencesEnabled();
  const style = useDocumentCitationStyle(own);
  const [picking, setPicking] = useState(false);
  // Works cited in this session, in order: numeric styles number by it, since
  // "[1]" on a slide cannot be traced back to its reference.
  const cited = useRef<ModuleReference[]>([]);
  if (!enabled || !moduleId) return null;
  const insert = (picked: ModuleReference[]) => {
    setPicking(false);
    const text = formatCitation(picked.map(reference => reference.csl), documentCitationStyle(own), cited.current.map(reference => reference.csl));
    for (const reference of picked) if (!cited.current.some(other => other.id === reference.id)) cited.current.push(reference);
    paste(editor, textClipboardParagraphs({ text }));
  };
  return {
    moduleId, cited, own, pick: () => setPicking(true),
    picker: picking && <ReferencePicker moduleId={moduleId} style={style} onClose={() => { setPicking(false); editor.focus(); }} onInsert={insert} />,
  };
}

export function PresentationCitationTools({ editor, citations, disabled, close }: { editor: PptxEditorInstance; citations: ReturnType<typeof usePresentationCitations>; disabled: boolean; close?: () => void }) {
  if (!citations) return null;
  const { moduleId } = citations;
  const referencesSlide = async () => {
    close?.();
    const references = await listReferences(moduleId);
    const style = documentCitationStyle(citations.own);
    const inDeck = references.filter(reference => editor.find.matches(citationLabel(reference.csl, style), { matchCase: true, wholeWord: false }).length);
    const cited = [...citations.cited.current, ...inDeck.filter(reference => !citations.cited.current.some(other => other.id === reference.id))];
    if (!cited.length) { toast.message("Cite a reference on a slide first"); return; }
    // A blank slide at the end, holding one text box over most of it.
    const before = editor.snapshot();
    editor.goToSlide(before.slides.length - 1);
    const blank = before.layouts?.find(layout => /^blank$/i.test(layout.name ?? "")) ?? before.layouts?.find(layout => /title only/i.test(layout.name ?? ""));
    if (!editor.exec(blank ? { type: "addSlide", layoutId: blank.id } : { type: "addSlide" }).ok) return;
    const entries = formatBibliography(cited.map(reference => reference.csl), style);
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
