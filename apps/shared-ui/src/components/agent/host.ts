// What the agent can see of, and show in, this window.
import { highlight, revealPassage } from "@/lib/agent/citation";
import { useEffect, useRef } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { execEditor } from "@/editor-host/commands";
import { chat, setAgentHost } from "@/lib/agent/chat";
import { listBlocks } from "@/lib/agent/note-blocks";
import { readNote } from "@/lib/agent/notes";
import type { AgentContext, AgentHost, OpenTarget } from "@/lib/agent/tools";
import { useActiveEditor } from "@/lib/active-editor-context";
import { windowViewStorage } from "@/lib/backend";
import { openModuleId } from "@/lib/open-module";
import { readFileSide, updateFileSide, useFileSide, HAS_FILE_SIDE } from "@/lib/file-side";
import { readFilesPreview } from "@/lib/files-preview-state";
import { parsePdfPane, readPdfView } from "@/lib/pdf-state";
import { chatShowing } from "@/lib/agent/settings";
import { requestPdfPage } from "@/lib/pdf-pane";
import { usePdfPane } from "@/lib/pdf-pane";
import { useDocuments } from "@/lib/use-documents";

// The file last open in the module's Files side, whether or not it shows.
function lastFile(moduleId: string) {
  try {
    return parsePdfPane(JSON.parse(windowViewStorage().getItem(`pdf-pane:${moduleId}`) ?? "null")).active ?? undefined;
  } catch { return undefined; }
}

/** What the composer and suggestions say the user is on. */
export function useWhere() {
  const match = useRouterState({ select: state => state.matches[state.matches.length - 1] });
  const moduleMatch = useRouterState({ select: state => openModuleId(state.matches) });
  const params = match.params as { documentId?: string };
  // Beside a full-page file, the note or file last shown there counts too.
  const reading = useFileSide(params.documentId ?? "");
  const side_ = HAS_FILE_SIDE && params.documentId && reading.used ? reading : undefined;
  const { data: documents } = useDocuments();
  const moduleId = moduleMatch ?? (match.search as { module?: string }).module
    ?? (side_?.view === "note" ? side_.noteModuleId ?? documents?.find(doc => doc.id === params.documentId)?.moduleId ?? undefined : undefined);
  const otherDocumentId = side_?.view === "files" && side_.fileId !== params.documentId ? side_.fileId : undefined;
  const pane = usePdfPane(moduleId ?? "");
  const page = params.documentId ? "file" as const : match.routeId === "/questions" ? "questions" as const
    : match.routeId === "/review" ? "review" as const : match.routeId === "/$moduleId/" ? "note" as const : "other" as const;
  // The Files page previews one file; elsewhere it is the side panel's.
  const side = match.routeId === "/files/" ? readFilesPreview(moduleId) : moduleId ? pane.active : undefined;
  return { page, moduleId, documentId: params.documentId ?? side ?? undefined, otherDocumentId };
}

/** A removed chip stays removed until its item is opened again. */
export function useIncludeOpened() {
  const { moduleId, documentId, otherDocumentId } = useWhere();
  const routed = useRouterState({ select: state => (state.matches[state.matches.length - 1].params as { documentId?: string }).documentId });
  const before = useRef<(string | undefined)[]>([]);
  useEffect(() => {
    const now = [moduleId && `module:${moduleId}`, documentId && `file:${documentId}`, otherDocumentId && `file:${otherDocumentId}`, routed && `file:${routed}`];
    const opened = now.filter((key, slot) => key && key !== before.current[slot]);
    before.current = now;
    if (chat.state.excluded.some(key => opened.includes(key))) chat.setState(state => ({ ...state, excluded: state.excluded.filter(key => !opened.includes(key)) }));
  }, [moduleId, documentId, otherDocumentId, routed]);
}

let current: AgentHost | undefined;

export const openTarget = (target: OpenTarget) => current?.open(target);

// Brings the changed words into view, without touching the caret.
function reveal(editor: import("@tiptap/core").Editor, words: string) {
  let found: number | undefined;
  editor.state.doc.descendants((node, pos) => {
    if (found === undefined && node.isTextblock && node.textContent.includes(words)) found = pos;
    return found === undefined;
  });
  const dom = found === undefined ? null : editor.view.nodeDOM(found);
  if (dom instanceof HTMLElement) dom.scrollIntoView({ block: "center" });
}

export function useAgentHost() {
  const router = useRouter();
  const { activeEditor } = useActiveEditor();
  const { data: documents } = useDocuments();
  const files = useRef(documents);
  files.current = documents;
  const moduleOf = (id: string) => files.current?.find(doc => doc.id === id)?.moduleId ?? undefined;
  const live = useRef(activeEditor);
  live.current = activeEditor;
  useEffect(() => {
    const host: AgentHost = {
      liveNote: () => live.current,
      context() {
        const match = router.state.matches[router.state.matches.length - 1];
        const params = match.params as { moduleId?: string; documentId?: string };
        const search = match.search as { module?: string; question?: string };
        const context: AgentContext = { page: match.routeId, moduleId: openModuleId(router.state.matches) ?? search.module, questionId: search.question };
        let beside = false;
        const reading = HAS_FILE_SIDE && params.documentId ? readFileSide(params.documentId) : undefined;
        if (reading?.used && reading.view === "note") {
          context.moduleId ??= reading.noteModuleId ?? moduleOf(params.documentId!);
          beside = reading.open;
        } else if (reading?.used && reading.fileId !== params.documentId) context.otherDocumentId = reading.fileId;
        const note = live.current;
        if ((match.routeId === "/$moduleId/" || beside) && note?.moduleId === context.moduleId && note?.isReady && !note.editor.isDestroyed) {
          const { doc, selection } = note.editor.state;
          if (!selection.empty) context.selection = doc.textBetween(selection.from, selection.to, "\n").slice(0, 1000);
          doc.nodesBetween(0, selection.from, node => {
            if (node.type.name === "heading") context.section = node.textContent;
          });
        }
        context.documentId = params.documentId
          ?? (router.state.location.pathname === "/files" ? readFilesPreview(context.moduleId) ?? undefined : context.moduleId ? lastFile(context.moduleId) : undefined);
        const { excluded } = chat.state;
        if (context.moduleId && excluded.includes(`module:${context.moduleId}`)) {
          delete context.moduleId;
          delete context.section;
          delete context.selection;
          delete context.questionId;
        }
        if (context.documentId && excluded.includes(`file:${context.documentId}`)) delete context.documentId;
        if (context.otherDocumentId && excluded.includes(`file:${context.otherDocumentId}`)) delete context.otherDocumentId;
        if (context.documentId) context.pdfPage = readPdfView(context.documentId).page;
        return context;
      },
      async open({ moduleId, documentId, page, questionId, headingRef, questions, todos, find, passage }) {
        // Beside a full-page file, show it there, unless that would cover a
        // chat that is still replying.
        const match = router.state.matches[router.state.matches.length - 1];
        const main = HAS_FILE_SIDE && match.routeId === "/files/$documentId" && !(chatShowing() && chat.state.status !== "idle")
          ? (match.params as { documentId: string }).documentId : undefined;
        if (main && documentId && documentId !== main && !passage) {
          updateFileSide(main, { open: true, view: "files", fileId: documentId });
          if (page) requestPdfPage(documentId, page);
          return;
        }
        if (documentId) {
          await router.navigate({ to: "/files/$documentId", params: { documentId }, search: page ? { page } : {} });
          if (page) requestPdfPage(documentId, page);
          if (passage) await revealPassage(passage, documentId);
          return;
        }
        if (todos) return void await router.navigate({ to: "/todo" });
        if (!moduleId) throw new Error("Say what to open.");
        if (questionId || questions) return void await router.navigate({ to: "/questions", search: { module: moduleId, question: questionId } });
        if (main && !passage) updateFileSide(main, { open: true, view: "note", noteModuleId: moduleId });
        else await router.navigate({ to: "/$moduleId", params: { moduleId } });
        if (passage) return revealPassage(passage, undefined, async () => {
          const note = live.current;
          if (note?.moduleId !== moduleId || !note.isReady || note.editor.isDestroyed) return false;
          const block = await readNote(host, moduleId, (doc, fragment) => listBlocks(doc, fragment).find(item => item.ref === passage.ref));
          const dom = block && note.editor.view.nodeDOM(block.pos);
          return dom instanceof Element && highlight(dom, passage.text);
        });
        if (!headingRef && !find) return;
        for (let attempt = 0; attempt < 40; attempt++) {
          const note = live.current;
          if (note?.moduleId === moduleId && note.isReady && !note.editor.isDestroyed) {
            if (find) return reveal(note.editor, find);
            const id = await readNote(host, moduleId, (doc, fragment) => listBlocks(doc, fragment).find(block => block.ref === headingRef)?.node.attrs["data-toc-id"]);
            if (!id || !execEditor(note.editor, "scrollToHeading", { id, revealHidden: true })) throw new Error("That section was not found.");
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      },
    };
    current = host;
    setAgentHost(host);
  }, [router]);
}
