import { useEffect, useLayoutEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AudioLines, Square } from "lucide-react";
import { toast } from "sonner";
import { ToolButton } from "@/components/ui/tool-button";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { useActiveEditor } from "@/lib/active-editor-context";
import { stopClip } from "@/lib/audio-clip";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { listDocuments } from "@/lib/documents";
import { lectureFolder, lectureName, lectureNames, nextLectureNumber } from "@/lib/lecture-names";
import { modulesQuery } from "@/lib/modules";
import { queryClient } from "@/lib/query-client";
import { canRecordLectures, clock, lectureCommand, openRecording, useLectureStatus } from "@/lib/lecture";

const microphoneHelp = IS_MAC ? "Check System Settings, Privacy & Security, Microphone."
  : IS_WINDOWS ? "Check Settings, Privacy & security, Microphone."
  : "Check the input device and its volume in your sound settings.";

const fail = (error: unknown) => toast.error("Lecture recording", { description: String(error instanceof Error ? error.message : error) });

/** Starts recording under the name and folder set in Settings. */
async function startRecording(moduleId: string, pending: string[]) {
  const { name, folder } = lectureNames.state;
  const [modules, documents] = await Promise.all([queryClient.ensureQueryData(modulesQuery), listDocuments()]);
  // One just stopped takes a moment to reach Files.
  const unfiled = pending.filter(id => !documents.some(doc => doc.id === id)).length;
  const context = { module: modules.find(module => module.id === moduleId)?.name ?? "", now: new Date() };
  const numbered = { ...context, number: nextLectureNumber(name, documents, moduleId, context, unfiled) };
  await lectureCommand("recording_start", { moduleId, name: lectureName(name, numbered), folder: lectureFolder(folder, numbered) });
}

export function LectureButton({ notePage }: { notePage: boolean }) {
  const status = useLectureStatus();
  const { activeEditor } = useActiveEditor();
  const navigate = useNavigate();
  const latestEditor = useRef(activeEditor);
  useLayoutEffect(() => { latestEditor.current = activeEditor; });
  const current = status?.active ?? status?.clip;
  const silent = current?.silent ?? false;
  useEffect(() => {
    if (silent) toast.warning("No sound from the microphone", { id: "lecture-silent", description: microphoneHelp });
    else toast.dismiss("lecture-silent");
  }, [silent]);
  const unwritten = current?.unwritten ?? false;
  useEffect(() => {
    if (unwritten) toast.error("The recording is not being saved", { id: "lecture-unwritten", duration: Infinity, description: "Free some space on this computer. What was recorded before is kept." });
    else toast.dismiss("lecture-unwritten");
  }, [unwritten]);
  const unsaved = JSON.stringify(status?.unsaved ?? []);
  useEffect(() => {
    const shown = (JSON.parse(unsaved) as { id: string; name: string }[]).map(({ id, name }) =>
      toast.error(`“${name}” could not be saved`, {
        id: `lecture-unsaved-${id}`, duration: Infinity, description: "The audio is still on this computer. Free some space, then retry.",
        action: { label: "Retry", onClick: event => {
          // Stays up until the recording is in Files.
          event.preventDefault();
          void lectureCommand("recording_retry", { documentId: id }).catch(fail);
        } },
      }));
    return () => shown.forEach(toastId => toast.dismiss(toastId));
  }, [unsaved]);
  if (!canRecordLectures() || !status) return null;

  const { active, clip } = status;
  if (clip) return (
    <div className="flex shrink-0 items-center">
      <ToolButton label="Stop recording" side="bottom" onClick={() => void stopClip(clip.name, () => latestEditor.current)}>
        <Square aria-hidden className="size-3.5 fill-destructive text-destructive" />
      </ToolButton>
      <span className="px-1.5 text-sm tabular-nums">{clock(clip.seconds)}</span>
    </div>
  );
  if (active) return (
    <div className="flex shrink-0 items-center">
      <ToolButton label="Stop recording" side="bottom" onClick={() => void lectureCommand("recording_stop").catch(fail)}>
        <Square aria-hidden className="size-3.5 fill-destructive text-destructive" />
      </ToolButton>
      <IconTooltip label="Show live transcript" side="bottom">
        <Button type="button" variant="ghost" size="sm" aria-label="Show live transcript" className="px-1.5 tabular-nums"
          onClick={() => void openRecording(navigate, active.id, active.moduleId).catch(fail)}>
          {clock(active.seconds)}
        </Button>
      </IconTooltip>
    </div>
  );

  if (!status.enabled || !notePage) return null;
  const editor = activeEditor?.isReady ? activeEditor.editor : null;
  return (
    <ToolButton label="Record lecture" side="bottom" disabled={!editor?.isEditable}
      onClick={() => {
        if (!activeEditor) return;
        void startRecording(activeEditor.moduleId, status.pending).catch(fail);
      }}>
      <AudioLines />
    </ToolButton>
  );
}
