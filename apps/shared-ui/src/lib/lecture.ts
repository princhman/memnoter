import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { audioInline } from "./card-audio";
import { documentDisplayName } from "./document-kinds";
import { call, isTauri, listen } from "./backend";
import { IS_MAC } from "./platform";
import { queryClient } from "./query-client";

/** Recording lectures is a Mac desktop feature for now. */
export const canRecordLectures = () => IS_MAC && isTauri();

export type LectureModel = {
  id: string; name: string; size: number;
  downloaded: boolean; downloading: boolean; received: number; error: string | null;
};
export type LectureStatus = {
  enabled: boolean;
  model: string;
  models: LectureModel[];
  active: { id: string; seconds: number; silent: boolean } | null;
  /** Recordings whose audio is still being filed or transcribed. */
  pending: string[];
};

const statusKey = ["lecture-status"];

export function useLectureStatus() {
  const enabled = canRecordLectures();
  useEffect(() => {
    if (!enabled) return;
    const unlisten = listen("recording-changed", () => {
      void queryClient.invalidateQueries({ queryKey: statusKey });
      void queryClient.invalidateQueries({ queryKey: ["recording-transcript"] });
    });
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
      data && (data.active || data.pending.length || data.models.some(model => model.downloading)) ? 1000 : false,
  }).data;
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
  const [player, fallback] = audioInline(doc.id, name, "audio/mp4");
  const span = document.createElement("span");
  span.setAttribute("data-memnoter-recording", "");
  span.setAttribute("data-file-id", doc.id);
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
export function useSavedRecordingToasts(open: (documentId: string) => void) {
  useEffect(() => {
    if (!canRecordLectures()) return;
    const take = () => void call<{ id: string; name: string }[]>("recording_take_saved").then(saved => {
      if (!Array.isArray(saved)) return;
      for (const { id, name } of saved) {
        toast(`${documentDisplayName(name)} saved to Files`, { id: `recording-${id}`, duration: 8000, action: { label: "Open", onClick: () => open(id) } });
      }
    }).catch(() => {});
    const unlisten = listen("recording-changed", take);
    void unlisten.then(take);
    window.addEventListener("focus", take);
    return () => {
      window.removeEventListener("focus", take);
      void unlisten.then(stop => stop());
    };
  }, [open]);
}

export function clock(seconds: number) {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const rest = String(whole % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
