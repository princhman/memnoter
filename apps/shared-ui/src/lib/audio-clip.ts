import type { EditorState } from "@tiptap/pm/state";
import { toast } from "sonner";
import type { useActiveEditor } from "./active-editor-context";
import { call } from "./backend";
import { lectureCommand } from "./lecture";

const fail = (error: unknown) => {
  toast.error("Audio recording", { description: String(error instanceof Error ? error.message : error) });
};

/** The caret, or just after a formula or code block it is in, which hold only text. */
function clipPosition({ selection: { $to }, schema }: EditorState) {
  for (let depth = $to.depth; depth > 0; depth--) {
    const node = $to.node(depth);
    if (node.inlineContent && !node.type.contentMatch.matchType(schema.nodes.inlineImage)) continue;
    return depth === $to.depth ? $to.pos : $to.after(depth + 1);
  }
  return $to.depth ? $to.after(1) : $to.pos;
}

export const startClip = (moduleId: string) => lectureCommand("clip_start", { moduleId }).catch(fail);

/** Puts the clip at the caret. Without a note to take it, it goes to Files. */
export async function stopClip(name: string, activeEditor: () => ReturnType<typeof useActiveEditor>["activeEditor"]) {
  try {
    const bytes = await lectureCommand<ArrayBuffer>("clip_stop");
    if (!bytes.byteLength) return;
    // Encoding takes a moment, and the note may have been closed during it.
    const active = activeEditor();
    const inserted = !!active?.isReady && !active.editor.isDestroyed && await active.insertAudio(
      active.editor, [new File([bytes], name, { type: "audio/mp4" })], clipPosition(active.editor.state));
    if (inserted) active.editor.view.focus();
    await call("clip_done", { keep: !inserted });
  } catch (error) { fail(error); }
}
