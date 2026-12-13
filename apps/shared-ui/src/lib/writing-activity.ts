import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { addedWords } from "./added-words";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useEffect } from "react";
import { call, isNativeHost } from "./backend";
import { createEditorWriteSync } from "./editor-write-sync";
import { headingId } from "./outline";
import { isWriteAdmitted, registerFlusher, type WritePermit } from "./write-lifecycle";

const writers = createEditorWriteSync(1500);
registerFlusher("writing-activity", writers.flush);

function chapter(tr: Transaction) {
  for (let i = tr.selection.$from.index(0); i >= 0; i--) {
    const node = tr.doc.maybeChild(i);
    if (node?.type.name === "heading" && node.attrs.level === 1) return headingId(node) ?? "";
  }
  return "";
}

export function useWritingActivity(editor: Editor | null, moduleId: string, ready: boolean) {
  useEffect(() => {
    if (!editor || !ready || isNativeHost()) return;
    let pending: { at: number; sectionId: string; words: number; activeMs: number } | undefined;
    let last = 0;
    const flush = async (permit?: WritePermit) => {
      debounce.cancel();
      const batch = pending;
      pending = undefined;
      if (!batch || !isWriteAdmitted(permit)) return;
      await writers.track(call("record_writing", { moduleId, ...batch }).catch(console.error));
    };
    const debounce = writers.attach(flush);
    const changed = ({ transaction }: { transaction: Transaction }) => {
      if (!editor.isFocused || !isWriteAdmitted() || !transaction.docChanged ||
          transaction.getMeta(ySyncPluginKey)?.isChangeOrigin) return;
      const at = Date.now();
      const elapsed = at - last;
      last = at;
      const words = addedWords(transaction);
      const activeMs = elapsed > 0 && elapsed < 30000 ? elapsed : 0;
      if (!words && !activeMs) return;
      const sectionId = chapter(transaction);
      if (pending && (pending.sectionId !== sectionId || new Date(pending.at).toDateString() !== new Date(at).toDateString())) void flush();
      pending ??= { at, sectionId, words: 0, activeMs: 0 };
      pending.words += words;
      pending.activeMs += activeMs;
      debounce.schedule();
    };
    const blur = () => { last = 0; void flush(); };
    editor.on("transaction", changed).on("blur", blur);
    return () => {
      editor.off("transaction", changed).off("blur", blur);
      debounce.stop();
    };
  }, [editor, moduleId, ready]);
}
