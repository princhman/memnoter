import { call, fileUrl, isNativeHost } from "./backend";
import { MAX_AUDIO_BYTES, playbackAudioMime } from "./card-audio";
import { requestSyncedFile } from "./sync/file-requests";

export async function readAudio(fileId: string, mime: string) {
  try {
    if (!isNativeHost()) {
      // Tauri's scoped asset protocol serves extensionless files. Rewrap the
      // bytes with the audio type so the browser can seek in the Blob.
      const path = await call<string>("resolve_card_image", { fileId });
      const response = await fetch(fileUrl(path)).catch(() => null);
      if (response?.ok) {
        const blob = await response.blob();
        if (!blob.size || blob.size > MAX_AUDIO_BYTES) throw new Error("Invalid audio size");
        return blob.slice(0, blob.size, mime);
      }
    }
    // iOS's image scheme has no audio ranges. The existing byte bridge also
    // covers desktop webviews that refuse fetch on the custom asset scheme.
    const file = await call<{ bytes: number[]; file_type: string }>("read_file", { moduleId: "", fileId });
    if (!file.bytes.length || file.bytes.length > MAX_AUDIO_BYTES) throw new Error("Invalid audio size");
    return new Blob([Uint8Array.from(file.bytes)], { type: playbackAudioMime(file.file_type) ?? mime });
  } catch (error) {
    requestSyncedFile(fileId);
    throw error;
  }
}

export const audioSources = new WeakMap<HTMLAudioElement, () => Promise<void>>();

let playback: { root: HTMLElement; abort: AbortController; current?: HTMLAudioElement } | undefined;

export function stopAudio(owner?: HTMLElement) {
  if (!playback || owner && playback.root !== owner && (!playback.current || !owner.contains(playback.current))) return;
  const { abort, current } = playback;
  playback = undefined;
  abort.abort();
  current?.pause();
}

async function playClips(root: HTMLElement, clips: HTMLAudioElement[], restart: boolean) {
  stopAudio();
  const next: NonNullable<typeof playback> = { root, abort: new AbortController() };
  playback = next;
  const { signal } = next.abort;
  try {
    for (const clip of clips) {
      if (signal.aborted) return;
      next.current = clip;
      try {
        if (!clip.hasAttribute("src")) await audioSources.get(clip)?.();
        if (signal.aborted || !clip.isConnected) return;
        if (!clip.hasAttribute("src")) continue;
        if (restart || clip.ended) clip.currentTime = 0;
        await new Promise<void>((resolve, reject) => {
          const listeners = new AbortController();
          const finish = () => { listeners.abort(); resolve(); };
          const { signal: events } = listeners;
          clip.addEventListener("ended", finish, { signal: events });
          clip.addEventListener("error", finish, { signal: events });
          signal.addEventListener("abort", finish, { signal: events });
          clip.play().catch(error => { listeners.abort(); reject(error); });
        });
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === "NotAllowedError")) return;
      }
    }
  } finally {
    if (playback === next) playback = undefined;
  }
}

export function replayAudio(root: HTMLElement, clips: HTMLAudioElement[]) {
  if (clips.length) void playClips(root, clips, true);
}

export function toggleAudio(clip: HTMLAudioElement) {
  if (playback?.current === clip) stopAudio();
  else void playClips(clip, [clip], false);
}
