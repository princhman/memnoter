import { CircleAlert, Pause, Play } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { audioSources, readAudio, stopAudio, toggleAudio } from "@/lib/audio-playback";
import { cn } from "@/lib/utils";
import { queryClient } from "@/lib/query-client";
import { syncedFilesStore } from "@/lib/sync/file-requests";

type AudioControlProps = { fileId: string; mime: string } & (
  { name: string; number?: never } | { name?: never; number?: number }
);

export function AudioControl({ fileId, mime, name, number }: AudioControlProps) {
  const media = useRef<HTMLAudioElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<number>();
  const durationId = useId();
  const onCard = name === undefined;
  const audioLabel = number === undefined ? "audio" : `audio ${number}`;
  const action = playing ? "Pause" : "Play";
  const label = failed
    ? name ? `Audio unavailable: ${name}` : number === undefined ? "Audio unavailable" : `Audio ${number} unavailable`
    : `${action} ${name ?? audioLabel}`;
  const Icon = failed ? CircleAlert : playing ? Pause : Play;
  const synced = useSelector(syncedFilesStore, state => state.version);

  useLayoutEffect(() => {
    const clip = media.current!;
    const control = button.current!;
    let url: string | undefined;
    let mounted = true;
    let loading: Promise<void> | undefined;
    const load = () => {
      if (url) return Promise.resolve();
      return loading ??= queryClient.fetchQuery({
        queryKey: ["audio-blob", fileId, mime],
        queryFn: () => readAudio(fileId, mime),
        staleTime: Infinity, gcTime: 30_000, retry: false,
      }).then(blob => {
        if (!mounted) return;
        url = URL.createObjectURL(blob);
        clip.src = url;
        setFailed(false);
      }).catch(() => { if (mounted) setFailed(true); })
        .finally(() => { loading = undefined; });
    };
    audioSources.set(clip, load);
    // Imported notes can contain hundreds of clips. Prepare only the ones the
    // reader can reach now, so a tap can play immediately on touch webviews.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    });
    observer.observe(control);
    return () => {
      mounted = false;
      observer.disconnect();
      stopAudio(clip);
      audioSources.delete(clip);
      if (url) {
        clip.removeAttribute("src");
        URL.revokeObjectURL(url);
      }
    };
  }, [fileId, mime]);

  useEffect(() => {
    const clip = media.current;
    if (clip && failed && !clip.hasAttribute("src")) void audioSources.get(clip)?.();
  // Retry when a synced asset arrives. A failed attempt alone should not loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synced]);

  return <span className="inline-block max-w-full align-middle whitespace-normal" contentEditable={false}>
    <audio ref={media} data-card-audio={fileId} preload="metadata" aria-hidden="true"
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onDurationChange={event => {
        const seconds = event.currentTarget.duration;
        setDuration(Number.isFinite(seconds) ? Math.ceil(seconds) : undefined);
      }}
      onError={() => { setPlaying(false); setFailed(true); }} />
    <button ref={button} type="button"
      className={cn("inline-flex max-w-full items-center gap-1.5 rounded-md px-2 text-sm leading-tight text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring",
        onCard ? "min-h-11 min-w-16" : "min-h-7 [@media(pointer:coarse)]:min-h-11")}
      aria-label={label}
      aria-describedby={onCard && !failed && duration !== undefined ? durationId : undefined}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { if (media.current) toggleAudio(media.current); }}>
      <Icon className={cn("shrink-0", onCard ? "size-4" : "size-3.5")} aria-hidden />
      {onCard ? <span id={durationId} className={cn("min-w-8 tabular-nums", (failed || duration === undefined) && "invisible")}>
        {duration === undefined ? "0:00" : `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")}`}
      </span> : <span className="max-w-52 truncate">{failed ? "Audio unavailable" : name}</span>}
    </button>
  </span>;
}
