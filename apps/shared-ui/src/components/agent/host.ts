// What the agent can see of, and show in, this window.
import { useEffect, useRef } from "react";
import { useRouter } from "@tanstack/react-router";
import { execEditor } from "@/editor-host/commands";
import { setAgentHost } from "@/lib/agent/chat";
import { listBlocks } from "@/lib/agent/note-blocks";
import { readNote } from "@/lib/agent/notes";
import type { AgentContext, AgentHost } from "@/lib/agent/tools";
import { useActiveEditor } from "@/lib/active-editor-context";
import { windowViewStorage } from "@/lib/backend";
import { openModuleId } from "@/lib/open-module";
import { parsePdfPane, readPdfView } from "@/lib/pdf-state";

function openPane(moduleId: string) {
  try {
    const pane = parsePdfPane(JSON.parse(windowViewStorage().getItem(`pdf-pane:${moduleId}`) ?? "null"));
    return pane.open ? pane.active ?? undefined : undefined;
  } catch { return undefined; }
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
        context.documentId = params.documentId ?? (context.moduleId ? openPane(context.moduleId) : undefined);
        if (context.documentId) context.pdfPage = readPdfView(context.documentId).page;
        return context;
      },
      async open({ moduleId, documentId, page, questionId, headingRef }) {
        if (documentId) return void await router.navigate({ to: "/files/$documentId", params: { documentId }, search: page ? { page } : {} });
        if (!moduleId) throw new Error("Say what to open.");
        if (questionId) return void await router.navigate({ to: "/questions", search: { module: moduleId, question: questionId } });
        await router.navigate({ to: "/$moduleId", params: { moduleId } });
        if (!headingRef) return;
        for (let attempt = 0; attempt < 40; attempt++) {
          const note = live.current;
          if (note?.moduleId === moduleId && note.isReady && !note.editor.isDestroyed) {
            const id = await readNote(host, moduleId, (doc, fragment) => listBlocks(doc, fragment).find(block => block.ref === headingRef)?.node.attrs["data-toc-id"]);
            if (!id || !execEditor(note.editor, "scrollToHeading", { id, revealHidden: true })) throw new Error("That section was not found.");
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      },
    };
    setAgentHost(host);
  }, [router]);
}
