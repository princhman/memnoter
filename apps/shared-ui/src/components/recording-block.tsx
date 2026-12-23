import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Pause, Play } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { call, fileUrl } from "@/lib/backend";
import { documentDisplayName } from "@/lib/document-kinds";
import { useDocuments } from "@/lib/use-documents";
import { clock, partId, useLectureStatus } from "@/lib/lecture";
import type { DocumentRecord } from "@/lib/documents";
import { cn } from "@/lib/utils";

type Transcript = { lines: { t: number; text: string }[] };

async function readRecording(contentId: string) {
  const path = await call<string>("resolve_card_image", { fileId: contentId });
  const response = await fetch(fileUrl(path));
  if (!response.ok) throw new Error("The audio could not be read");
  return (await response.blob()).slice(0, undefined, "audio/mp4");
}

export function Recording({ doc, open: initiallyOpen = false }: { doc: DocumentRecord; open?: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [open, setOpen] = useState(initiallyOpen);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  const status = useLectureStatus();
  const transcript = useQuery({
    queryKey: ["recording-transcript", doc.id],
    queryFn: () => call<Transcript | null>("recording_transcript", { documentId: doc.id }),
    // It arrives from the background worker here, or by sync from elsewhere.
    refetchInterval: ({ state }) => state.data ? false : 3000,
  }).data;

  useEffect(() => {
    if (!doc.available) return;
    let mounted = true;
    let created: string | undefined;
    void readRecording(doc.contentId ?? doc.id).then(blob => {
      if (!mounted) return;
      setUrl(created = URL.createObjectURL(blob));
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; if (created) URL.revokeObjectURL(created); };
  }, [doc.available, doc.contentId, doc.id]);

  const downloaded = status?.models.some(model => model.id === status.model && model.downloaded);
  const waiting = !status ? "No transcript yet"
    : !status.enabled ? "No transcript. Turn on lecture recording in Settings to make one."
    : !downloaded ? "The transcript will be made once the speech model is downloaded."
    : "Transcribing…";
  const play = (ms: number) => {
    const element = audio.current;
    if (!element) return;
    element.currentTime = ms / 1000;
    void element.play();
  };

  return (
    <div data-recording={doc.id} className="my-1 flex flex-col items-start gap-1 text-base">
      <span className="text-sm font-medium">{documentDisplayName(doc.name)}</span>
      {!doc.available ? <span className="text-sm text-muted-foreground">Downloading…</span>
        : failed ? <span className="text-sm text-muted-foreground">This recording could not be played.</span>
        : <div className="flex w-full max-w-md items-center gap-2">
            <audio ref={audio} preload="metadata" src={url}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
              onTimeUpdate={event => setAt(event.currentTarget.currentTime)}
              onDurationChange={event => setLength(event.currentTarget.duration || 0)} />
            <ToolButton type="button" label={playing ? "Pause" : "Play"} disabled={!url} onClick={() => {
              const element = audio.current!;
              if (element.paused) void element.play(); else element.pause();
            }}>{playing ? <Pause /> : <Play />}</ToolButton>
            <input type="range" aria-label="Position" min={0} max={length} step="any" value={at} disabled={!length}
              onChange={event => { audio.current!.currentTime = Number(event.target.value); }}
              className="min-w-0 flex-1 cursor-pointer accent-primary" />
            <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{clock(at)} / {clock(length)}</span>
          </div>}
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex cursor-pointer items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground">
        <ChevronRight aria-hidden className={cn("size-4", open && "rotate-90")} />
        Transcript
      </button>
      {open && (transcript
        ? transcript.lines.length
          ? <div className="flex w-full flex-col">
              {transcript.lines.map((line, index) => (
                  <button key={index} type="button" onClick={() => play(line.t)}
                    className="flex w-full cursor-pointer gap-3 rounded px-1 py-0.5 text-left text-sm hover:bg-accent hover:text-accent-foreground">
                    <span className="w-14 shrink-0 tabular-nums text-muted-foreground">{clock(line.t / 1000)}</span>
                    <span className="min-w-0 flex-1">{line.text}</span>
                  </button>
              ))}
            </div>
          : <span className="text-sm text-muted-foreground">No speech was found.</span>
        : <span className="text-sm text-muted-foreground">{waiting}</span>)}
    </div>
  );
}

/** A note's audio node is a lecture when its file is a recording document. */
export function NoteRecording({ fileId, clip }: { fileId: string; clip: ReactNode }) {
  const { data: docs } = useDocuments();
  const status = useLectureStatus();
  const parts: DocumentRecord[] = [];
  for (let part = 1; ; part++) {
    const doc = docs?.find(doc => doc.kind === "recording" && doc.id === partId(fileId, part));
    if (!doc) break;
    parts.push(doc);
  }
  const active = status?.active && [1, 2, 3, 4].some(part => partId(fileId, part) === status.active!.id);
  const saving = !parts.length && status?.pending.includes(fileId);
  if (!parts.length && !active && !saving) return clip;
  // Full width but inline, so the node's invisible text adds no line below.
  return <span className="inline-flex w-full flex-col align-bottom">
    {parts.map(doc => <Recording key={doc.id} doc={doc} />)}
    {(active || saving) && <span className="block py-1 text-sm text-muted-foreground">{active ? "Recording lecture…" : "Saving recording…"}</span>}
  </span>;
}
