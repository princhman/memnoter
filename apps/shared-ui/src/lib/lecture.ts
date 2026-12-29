import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { NavigateFn } from "@tanstack/react-router";
import { toast } from "sonner";
import { audioInline, recordingSrc } from "./card-audio";
import { documentDisplayName } from "./document-kinds";
import { listDocuments, type DocumentRecord } from "./documents";
import { openPdfDestination } from "./pdf-destinations";
import { call, isTauri, listen } from "./backend";
import { IS_IOS } from "./platform";
import { queryClient } from "./query-client";

/** The desktop apps record here; iPhone and iPad have their own recorder. */
export const canRecordLectures = () => !IS_IOS && isTauri();

export type LectureModel = {
  id: string; name: string; size: number;
  downloaded: boolean; downloading: boolean; received: number; error: string | null;
};
export type LectureStatus = {
  enabled: boolean;
  model: string;
  models: LectureModel[];
  /** The speaker model, which comes with any speech model. */
  voices?: LectureModel;
  active: { id: string; moduleId: string; seconds: number; silent: boolean; unwritten?: boolean } | null;
  /** A clip being recorded for a note. */
  clip?: { name: string; seconds: number; silent: boolean; unwritten: boolean } | null;
  /** Recordings whose audio is still being filed or transcribed. */
  pending: string[];
  /** Captured recordings that could not be put in Files. */
  unsaved?: { id: string; name: string }[];
};

const statusKey = ["lecture-status"];

export function useLectureStatus() {
  const enabled = canRecordLectures();
  useEffect(() => {
    if (!enabled) return;
    const unlisten = listen("recording-changed", () => {
      void queryClient.invalidateQueries({ queryKey: statusKey });
      void queryClient.invalidateQueries({ queryKey: ["recording-transcript"] });
      void queryClient.invalidateQueries({ queryKey: ["recording-progress"] });
    // Without events the polling below still catches up.
    }).catch(() => () => {});
    return () => { void unlisten.then(stop => stop()); };
  }, [enabled]);
  return useQuery({
    queryKey: statusKey,
    // A host without the recorder answers with nothing usable.
    queryFn: () => call<LectureStatus | null>("recording_status")
      .then(status => Array.isArray(status?.models) ? status : null),
    enabled,
    // The window is often behind others during a lecture.
    refetchIntervalInBackground: true,
    refetchInterval: ({ state: { data } }) =>
      data && (data.active || data.clip || data.pending.length || data.models.some(model => model.downloading)) ? 1000 : false,
  }).data;
}

/** A recording whose transcript is not finished. Its lines stay on this computer. */
export type RecordingProgress = {
  name: string; moduleId: string | null;
  state: "recording" | "transcribing" | "queued" | "failed";
  percent: number;
  lines: { t: number; text: string }[];
};

export function useRecordingProgress(documentId: string | null, wanted: boolean) {
  return useQuery({
    queryKey: ["recording-progress", documentId],
    queryFn: () => call<RecordingProgress | null>("recording_progress", { documentId })
      .then(progress => Array.isArray(progress?.lines) ? progress : null),
    enabled: canRecordLectures() && !!documentId && wanted,
    refetchInterval: 1000,
    refetchIntervalInBackground: true,
  }).data;
}

/** A lecture still being recorded or saved, shown as the file it is about to be. */
export function useUnfiledRecording(id: string | null, docs: DocumentRecord[] | undefined) {
  const status = useLectureStatus();
  const filed = !!docs?.some(doc => doc.id === id);
  const pending = !!id && !filed && !!status?.pending.includes(id);
  const progress = useRecordingProgress(id, pending);
  // Kept while Files catches up with a recording that has just been saved.
  const last = useRef<DocumentRecord | undefined>(undefined);
  if (filed || last.current?.id !== id) last.current = undefined;
  if (pending && progress?.name) last.current = {
    id: id!, contentId: id!, kind: "recording", name: progress.name, moduleId: progress.moduleId,
    moduleName: null, size: 0, pageCount: null, createdAt: 0, available: true,
  };
  return last.current;
}

/** Beside its module's note, or full screen when it has no module. */
export function openRecording(navigate: NavigateFn, id: string, moduleId: string | null) {
  return openPdfDestination(navigate, moduleId ? "beside" : "fullscreen", { id, moduleId });
}

export async function lectureCommand<T>(command: string, args?: object) {
  const result = await call<T>(command, args);
  await queryClient.invalidateQueries({ queryKey: statusKey });
  return result;
}

/** Puts a player for this recording on the clipboard, to paste into a note.
 *  Anywhere else it pastes as the recording's name. */
export function copyRecording(doc: { id: string; name: string }) {
  const name = documentDisplayName(doc.name);
  const [player, fallback] = audioInline(undefined, name, "audio/mp4");
  const span = document.createElement("span");
  span.setAttribute("data-memnoter-recording", "");
  span.setAttribute("src", recordingSrc(doc.id));
  span.setAttribute("alt", player.attrs!.alt);
  span.textContent = name;
  let copied = false;
  const write = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData!.setData("text/plain", name);
    event.clipboardData!.setData("text/html", span.outerHTML + fallback.text);
    copied = true;
  };
  document.addEventListener("copy", write, { capture: true, once: true });
  // With nothing selected, WKWebView reports failure although the handler's
  // data reaches the clipboard, so only the handler says whether it worked.
  document.execCommand("copy");
  document.removeEventListener("copy", write, { capture: true });
  if (!copied) toast.error("The recording could not be copied");
}

/** Says where a finished or recovered recording went. */
export function useSavedRecordingToasts(navigate: NavigateFn) {
  useEffect(() => {
    if (!canRecordLectures()) return;
    const open = async (id: string, moduleId: string | null) => {
      // It may have been moved since it was saved.
      const doc = (await listDocuments()).find(doc => doc.id === id);
      await openRecording(navigate, id, doc ? doc.moduleId : moduleId);
    };
    const take = () => void call<{ id: string; name: string; moduleId: string | null }[]>("recording_take_saved").then(saved => {
      if (!Array.isArray(saved)) return;
      for (const { id, name, moduleId } of saved) {
        toast(`${documentDisplayName(name)} saved to Files`, { id: `recording-${id}`, duration: 8000, action: { label: "Open",
          onClick: () => void open(id, moduleId).catch(() => toast.error("The recording could not be opened")) } });
      }
    }).catch(() => {});
    const unlisten = listen("recording-changed", take);
    void unlisten.then(take);
    window.addEventListener("focus", take);
    return () => {
      window.removeEventListener("focus", take);
      void unlisten.then(stop => stop());
    };
  }, [navigate]);
}

export function clock(seconds: number) {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const rest = String(whole % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
