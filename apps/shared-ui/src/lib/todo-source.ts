import { useQueries } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import { useMemo } from "react";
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

// "Module > Section", or "Module > … / Section" for one under another.
function sectionLabel(moduleName: string, path: string[]) {
  return `${moduleName} > ${path.length > 1 ? "… / " : ""}${path[path.length - 1]}`;
}

export type TodoSourceView = {
  label: string;
  // The whole path, where the label leaves out the sections in between.
  fullLabel?: string;
  icon: "heading" | "pdf" | "question";
  missing: boolean;
  open: (() => void) | null;
};

const noteQuery = (moduleId: string) => ({
  queryKey: ["mention-note", moduleId],
  staleTime: Infinity,
  queryFn: async () => {
    const doc = await loadStoredNote(moduleId);
    try { return extractMentions(orderedNoteJSON(doc)); }
    finally { doc.destroy(); }
  },
});

// What rows need to name and open their sources, looked up once for the whole
// list: a lookup per row made a long list take seconds to appear.
export function useTodoSources(todos: Todo[]): (todo: Todo) => TodoSourceView | null {
  const router = useRouter();
  const { data: modules, isFetching: fetchingModules } = useModules();
  const { data: documents, isFetching: fetchingDocuments } = useDocuments();
  const moduleById = useMemo(() => new Map(modules?.map(module => [module.id, module])), [modules]);
  const pdfById = useMemo(() => new Map(documents?.filter(doc => doc.kind === "pdf").map(doc => [doc.id, doc])), [documents]);
  const linked = (type: "heading" | "question") => [...new Set(todos.flatMap(({ source }) =>
    source?.type === type && moduleById.has(source.moduleId) ? [source.moduleId] : []))];

  // The open note's headings are read from its editor, so a rename shows at once.
  const { activeEditor } = useActiveEditor();
  const headingModules = linked("heading");
  const open = activeEditor?.isReady && headingModules.includes(activeEditor.moduleId) ? activeEditor : null;
  const liveTitles = useEditorState({
    editor: open?.editor ?? null,
    selector: ({ editor }) => editor ? Object.fromEntries(outline(editor.state.doc).map(heading => [heading.id, [...heading.ancestors.map(item => item.title), heading.title]])) : null,
  });
  const storedModules = headingModules.filter(id => id !== open?.moduleId);
  const notes = useQueries({ queries: storedModules.map(noteQuery) });
  const questionModules = linked("question");
  const banks = useQueries({ queries: questionModules.map(id => bankIndexQuery(id, true)) });

  const noteTitles = new Map(storedModules.map((id, index) => [id, {
    fetching: notes[index].isFetching,
    titles: notes[index].data && new Map(notes[index].data.headings.map(heading => [heading.id, [...heading.path, heading.title]])),
  }]));
  const questionTitles = new Map(questionModules.map((id, index) => {
    const bank = banks[index].data;
    const questions = bank && [...bank.questions].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    return [id, {
      fetching: banks[index].isFetching,
      // Null is a module without a bank; undefined has not been read yet.
      titles: bank === undefined ? undefined : new Map(questions?.map((question, at) => [question.id, questionLabel(question.title, at + 1)])),
    }];
  }));

  return todo => {
    const source = todo.source;
    if (!source) return null;
    const pdf = source.type === "pdf" ? pdfById.get(source.documentId) : undefined;
    const moduleId = source.type === "pdf" ? pdf?.moduleId ?? source.moduleId ?? todo.moduleId : source.moduleId;
    const module = moduleId ? moduleById.get(moduleId) : undefined;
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
    const live = !!module && module.id === open?.moduleId;
    const note = module && noteTitles.get(module.id);
    const bank = module && questionTitles.get(module.id);
    if (source.type === "heading" && module) {
      const path = live ? liveTitles?.[source.headingId] : note?.titles?.get(source.headingId);
      if (path) return {
        // A section under another names its module and itself, with the rest on hover.
        label: sectionLabel(module.name, path),
        fullLabel: path.length > 1 ? `${module.name} > ${path.join(" / ")}` : undefined,
        icon: "heading", missing: false,
        open: () => openSidebarSection(module.id, { kind: "heading", id: source.headingId }, router),
      };
    }
    if (source.type === "question" && module) {
      const title = bank?.titles?.get(source.questionId);
      if (title !== undefined) return {
        label: `${module.name} > ${/^\d+$/.test(title) ? `Question ${title}` : title}`, icon: "question", missing: false,
        open: () => { void router.navigate({ to: "/questions", search: { module: module.id, question: source.questionId } }); },
      };
    }
    const missing = source.type === "pdf" ? !!documents && !fetchingDocuments
      : !module ? !!modules && !fetchingModules
      : source.type === "heading" ? live || (!!note?.titles && !note.fetching)
      : !!bank?.titles && !bank.fetching;
    return { label: source.label, icon: source.type, missing, open: missing ? fallback : null };
  };
}

const noteSelector = ".tiptap.ProseMirror:not([data-todo-field])";
const pdfSelector = ".pdf-viewer[data-pdf-location]";
const isVisible = (element: HTMLElement) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
function pdfLocation(reader: HTMLElement): { id: string; page: number; fullscreen: boolean } {
  return JSON.parse(reader.dataset.pdfLocation!);
}

const dialogs = '[role="dialog"], [role="alertdialog"]';
export type SelectionEnds = [anchor: Node, anchorOffset: number, focus: Node, focusOffset: number];

export function selectionEnds(): SelectionEnds | null {
  const selection = window.getSelection();
  return selection?.anchorNode && selection.focusNode
    ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] : null;
}

let previousFocus: Element | null = null;
let previousSelection: SelectionEnds | null = null;
if (typeof document !== "undefined") {
  // Opening the command palette transfers focus, and the selection with it,
  // before its command runs.
  document.addEventListener("focusin", event => {
    if (event.target instanceof Element && !event.target.closest(dialogs)) previousFocus = event.target;
  });
  document.addEventListener("selectionchange", () => {
    const ends = selectionEnds();
    const node = ends?.[0];
    const element = node instanceof Element ? node : node?.parentElement;
    if (element && !element.closest(dialogs)) previousSelection = ends;
  });
}

// Where the keyboard was before any dialog, and what was selected there.
export function focusOrigin(fromPalette = false): { element: Element | null; selection: SelectionEnds | null } {
  const focused = document.activeElement;
  // WebKit briefly focuses the body between closing the palette and restoring the editor.
  const usePrevious = focused?.closest(dialogs) || (fromPalette && focused === document.body);
  return usePrevious && previousFocus?.isConnected
    ? { element: previousFocus, selection: previousSelection }
    : { element: focused, selection: selectionEnds() };
}

export function captureTodoPlace(origin = focusOrigin().element): {
  moduleId?: string;
  source?: TodoSource;
  label?: string;
  title?: string;
} {
  const path = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const modules = queryClient.getQueryData<Module[]>(modulesKey) ?? [];
  const scopedId = new URLSearchParams(location.search).get("module");
  const scope = modules.find(module => module.id === (scopedId ?? path[0]));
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
      const label = sectionLabel(scope.name, [...heading.ancestors.map(item => item.title), heading.title]);
      return { moduleId: scope.id, source: { type: "heading", moduleId: scope.id, headingId: heading.id, label }, label, title };
    }
    return { moduleId: scope.id, label: scope.name, title };
  }

  return scope ? { moduleId: scope.id, label: scope.name } : {};
}
