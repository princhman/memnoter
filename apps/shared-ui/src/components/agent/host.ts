// What the agent can see of, and show in, this window.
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
import { readFilesPreview } from "@/lib/files-preview-state";
import { parsePdfPane, readPdfView } from "@/lib/pdf-state";
import { usePdfPane } from "@/lib/pdf-pane";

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
  const moduleId = moduleMatch ?? (match.search as { module?: string }).module;
  const pane = usePdfPane(moduleId ?? "");
  const page = params.documentId ? "file" as const : match.routeId === "/questions" ? "questions" as const
    : match.routeId === "/review" ? "review" as const : match.routeId === "/$moduleId/" ? "note" as const : "other" as const;
  // The Files page previews one file; elsewhere it is the side panel's.
  const side = match.routeId === "/files/" ? readFilesPreview(moduleId) : moduleId ? pane.active : undefined;
  return { page, moduleId, documentId: params.documentId ?? side ?? undefined };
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
        const note = live.current;
        if (match.routeId === "/$moduleId/" && note?.moduleId === context.moduleId && note?.isReady && !note.editor.isDestroyed) {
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
        if (context.documentId) context.pdfPage = readPdfView(context.documentId).page;
        return context;
      },
      async open({ moduleId, documentId, page, questionId, headingRef, questions, todos, find }) {
        if (documentId) return void await router.navigate({ to: "/files/$documentId", params: { documentId }, search: page ? { page } : {} });
        if (todos) return void await router.navigate({ to: "/todo" });
        if (!moduleId) throw new Error("Say what to open.");
        if (questionId || questions) return void await router.navigate({ to: "/questions", search: { module: moduleId, question: questionId } });
        await router.navigate({ to: "/$moduleId", params: { moduleId } });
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
