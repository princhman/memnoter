import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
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

/** Long recordings continue in further files; this matches the desktop's ids. */
export function partId(first: string, part: number) {
  const tail = (parseInt(first.slice(-4), 16) + part - 1) & 0xffff;
  return first.slice(0, -4) + tail.toString(16).padStart(4, "0");
}

export function clock(seconds: number) {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const rest = String(whole % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
