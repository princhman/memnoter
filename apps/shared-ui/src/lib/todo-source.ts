import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import { useActiveEditor } from "./active-editor-context";
import { documentDownloadName } from "./document-kinds";
import type { DocumentRecord } from "./documents";
import { extractMentions } from "./mention-index";
import { modulesKey, useModules } from "./modules";
import { loadStoredNote } from "./note-index";
import { outline } from "./outline";
import { openPdfDestination } from "./pdf-destinations";
import { readPdfTextSelection } from "./pdf-text-selection";
import { bankIndexQuery, questionLabel } from "./question-bank";
import { queryClient } from "./query-client";
import { orderedNoteJSON } from "./section-order";
import { openSidebarSection } from "./sidebar-sections";
import { setModulePage } from "./store";
import type { Todo, TodoSource } from "./todos";
import type { Module } from "./types";
import { documentsKey, useDocuments } from "./use-documents";

function pdfLabel(doc: DocumentRecord, page: number) {
  return `${documentDownloadName(doc.name, "pdf")}, page ${page}`;
}

export function useTodoSource(todo: Todo): {
  label: string;
  icon: "heading" | "pdf" | "question";
  missing: boolean;
  open: (() => void) | null;
} | null {
  const router = useRouter();
  const source = todo.source;
  const { data: modules, isFetching: fetchingModules } = useModules();
  const { data: documents, isFetching: fetchingDocuments } = useDocuments();
  const pdf = source?.type === "pdf" ? documents?.find(doc => doc.id === source.documentId && doc.kind === "pdf") : undefined;
  const moduleId = source?.type === "pdf" ? pdf?.moduleId ?? source.moduleId ?? todo.moduleId : source?.moduleId;
  const module = modules?.find(record => record.id === moduleId);
  const { activeEditor } = useActiveEditor();
  const editor = source?.type === "heading" && activeEditor?.isReady && moduleId === activeEditor.moduleId
    ? activeEditor.editor : null;
  const liveTitle = useEditorState({
    editor,
    selector: ({ editor }) => source?.type === "heading" && editor
      ? outline(editor.state.doc).find(heading => heading.id === source.headingId)?.title : undefined,
  });
  const note = useQuery({
    queryKey: ["mention-note", moduleId],
    enabled: source?.type === "heading" && !!module && !editor,
    staleTime: Infinity,
    queryFn: async () => {
      const doc = await loadStoredNote(moduleId!);
      try { return extractMentions(orderedNoteJSON(doc)); }
      finally { doc.destroy(); }
    },
  });
  const { data: bank, isFetching: fetchingBank } = useQuery(bankIndexQuery(moduleId ?? "", source?.type === "question" && !!module));
  if (!source) return null;

  const fallback = module ? () => {
    setModulePage(module.id, "notes");
    void router.navigate({ to: "/$moduleId", params: { moduleId: module.id } });
  } : null;

  if (source.type === "pdf" && pdf && (pdf.pageCount === null || source.page <= pdf.pageCount)) {
    return {
      label: pdfLabel(pdf, source.page), icon: "pdf", missing: false,
      open: () => { void openPdfDestination(router.navigate, "fullscreen", { id: pdf.id, page: source.page }); },
    };
  }
  if (source.type === "heading" && module) {
    const title = editor ? liveTitle : note.data?.headings.find(heading => heading.id === source.headingId)?.title;
    if (title) return {
      label: `${module.name} / ${title}`, icon: "heading", missing: false,
      open: () => openSidebarSection(module.id, { kind: "heading", id: source.headingId }, router),
    };
  }
  if (source.type === "question" && module && bank) {
    const questions = [...bank.questions].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const index = questions.findIndex(question => question.id === source.questionId);
    if (index !== -1) {
      const title = questionLabel(questions[index].title, index + 1);
      return {
        label: `${module.name} / ${/^\d+$/.test(title) ? `Question ${title}` : title}`, icon: "question", missing: false,
        open: () => { void router.navigate({ to: "/questions", search: { module: module.id, question: source.questionId } }); },
      };
    }
  }
  const missing = source.type === "pdf" ? !!documents && !fetchingDocuments
    : !module ? !!modules && !fetchingModules
    : source.type === "heading" ? !!editor || (!!note.data && !note.isFetching)
    : bank !== undefined && !fetchingBank;
  return { label: source.label, icon: source.type, missing, open: missing ? fallback : null };
}

const noteSelector = ".tiptap.ProseMirror";
const pdfSelector = ".pdf-viewer[data-pdf-location]";
const isVisible = (element: HTMLElement) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
function pdfLocation(reader: HTMLElement): { id: string; page: number; fullscreen: boolean } {
  return JSON.parse(reader.dataset.pdfLocation!);
}

let previousFocus: Element | null = null;
if (typeof document !== "undefined") {
  // Opening the command palette transfers focus before its command runs.
  document.addEventListener("focusin", event => {
    if (event.target instanceof Element && !event.target.closest('[role="dialog"], [role="alertdialog"]')) {
      previousFocus = event.target;
    }
  });
}

export function captureTodoPlace(): {
  moduleId?: string;
  source?: TodoSource;
  label?: string;
  title?: string;
} {
  const path = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const modules = queryClient.getQueryData<Module[]>(modulesKey) ?? [];
  const scopedId = new URLSearchParams(location.search).get("module");
  const scope = modules.find(module => module.id === (scopedId ?? path[0]));
  const focused = document.activeElement;
  const origin = focused?.closest('[role="dialog"]') && previousFocus?.isConnected ? previousFocus : focused;
  const toolbar = origin?.closest<HTMLElement>("#pdf-toolbar");
  const reader = toolbar && isVisible(toolbar)
    ? Array.from(document.querySelectorAll<HTMLElement>(pdfSelector)).find(view => isVisible(view) && pdfLocation(view).fullscreen)
    : origin?.closest<HTMLElement>(pdfSelector);
  if (reader && isVisible(reader)) {
    const documents = queryClient.getQueryData<DocumentRecord[]>(documentsKey) ?? [];
    const { id, page } = pdfLocation(reader);
    const doc = documents.find(item => item.id === id && item.kind === "pdf");
    if (doc) {
      const label = pdfLabel(doc, page);
      const title = readPdfTextSelection(reader, doc)?.parts.map(part => part.text).join(" ").replace(/\s+/g, " ").trim();
      const moduleId = doc.moduleId ?? undefined;
      return { moduleId, source: { type: "pdf", documentId: id, page, label, moduleId }, label, title };
    }
  }

  const note = origin?.closest(noteSelector) as (HTMLElement & { editor?: Editor }) | null | undefined;
  const editor = note?.editor;
  if (scope && editor && !editor.isDestroyed) {
    const { doc, selection } = editor.state;
    const { $head, from, to } = selection;
    const pos = $head.depth > 0 ? $head.before(1) : $head.pos;
    const headings = outline(doc).filter(item => item.pos <= pos);
    const heading = headings[headings.length - 1];
    const title = selection.empty ? undefined : doc.textBetween(from, to, " ").replace(/\s+/g, " ").trim() || undefined;
    if (heading?.id) {
      const label = `${scope.name} / ${heading.title}`;
      return { moduleId: scope.id, source: { type: "heading", moduleId: scope.id, headingId: heading.id, label }, label, title };
    }
    return { moduleId: scope.id, label: scope.name, title };
  }

  return scope ? { moduleId: scope.id, label: scope.name } : {};
}
