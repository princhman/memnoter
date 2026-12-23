import { useEffect } from "react";
import { AudioLines, Square } from "lucide-react";
import { toast } from "sonner";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/core";
import { ToolButton } from "@/components/ui/tool-button";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { useActiveEditor } from "@/lib/active-editor-context";
import { audioInline } from "@/lib/card-audio";
import { canRecordLectures, clock, lectureCommand, useLectureStatus } from "@/lib/lecture";

const fail = (error: unknown) => toast.error("Lecture recording", { description: String(error instanceof Error ? error.message : error) });

// The recording takes its own paragraph below the block being written, and
// typing carries on underneath it.
export function insertRecording(editor: Editor, id: string, name: string) {
  const { state } = editor;
  const { $from } = state.selection;
  const depth = $from.depth ? 1 : 0;
  const empty = depth && $from.parent.type.name === "paragraph" && $from.depth === 1 && !$from.parent.content.size;
  const from = empty ? $from.before(1) : depth ? $from.after(1) : $from.pos;
  const to = empty ? $from.after(1) : from;
  const paragraph = state.schema.nodeFromJSON({ type: "paragraph", content: audioInline(id, name, "audio/mp4") });
  const next = state.schema.nodes.paragraph.create();
  const tr = state.tr.replaceWith(from, to, [paragraph, next]);
  tr.setSelection(TextSelection.create(tr.doc, from + paragraph.nodeSize + 1));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
}

export function LectureButton({ notePage }: { notePage: boolean }) {
  const status = useLectureStatus();
  const { activeEditor } = useActiveEditor();
  const silent = status?.active?.silent ?? false;
  useEffect(() => {
    if (silent) toast.warning("No sound from the microphone", { id: "lecture-silent", description: "Check System Settings, Privacy & Security, Microphone." });
    else toast.dismiss("lecture-silent");
  }, [silent]);
  if (!canRecordLectures() || !status) return null;

  if (status.active) return (
    <IconTooltip label="Stop recording" side="bottom">
      <Button type="button" variant="ghost" size="sm" aria-label="Stop recording" className="shrink-0 gap-1.5 tabular-nums"
        onClick={() => void lectureCommand("recording_stop").catch(fail)}>
        <Square aria-hidden className="size-3.5 fill-destructive text-destructive" />
        {clock(status.active.seconds)}
      </Button>
    </IconTooltip>
  );

  if (!status.enabled || !notePage) return null;
  const editor = activeEditor?.isReady ? activeEditor.editor : null;
  return (
    <ToolButton label="Record lecture" side="bottom" disabled={!editor?.isEditable}
      onClick={() => {
        if (!editor || !activeEditor) return;
        void lectureCommand<{ id: string; name: string }>("recording_start", { moduleId: activeEditor.moduleId })
          .then(({ id, name }) => { if (!editor.isDestroyed) insertRecording(editor, id, name); })
          .catch(fail);
      }}>
      <AudioLines />
    </ToolButton>
  );
}
