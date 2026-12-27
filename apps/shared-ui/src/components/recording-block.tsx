import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Pause, Play } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TranscriptLines } from "@/components/recording-transcript";
import { canFilter, keptPosition, showEverything, skippedRanges, type Transcript, type TranscriptView } from "@/lib/lecture-transcript";
import { call, fileUrl, isNativeHost, isTauri } from "@/lib/backend";
import { hasWebShell } from "@/lib/web-shell";
import { IS_IOS, IS_MAC } from "@/lib/platform";
import { documentDisplayName } from "@/lib/document-kinds";
import { queryClient } from "@/lib/query-client";
import { useDocuments } from "@/lib/use-documents";
import { canRecordLectures, clock, lectureCommand, useLectureStatus, useRecordingProgress } from "@/lib/lecture";
import type { DocumentRecord } from "@/lib/documents";
import { cn } from "@/lib/utils";

/** A desktop webview may lack an AAC decoder, as Linux often does, so the app
 * decodes the audio for it. */
const needsDecoding = () => !IS_MAC && !IS_IOS && isTauri()
  && !document.createElement("audio").canPlayType('audio/mp4; codecs="mp4a.40.2"');

async function readRecording(documentId: string, contentId: string) {
  if (needsDecoding()) return new Blob([await call<ArrayBuffer>("recording_wav", { documentId })], { type: "audio/wav" });
  const path = await call<string>("resolve_card_image", { fileId: contentId });
  const response = await fetch(fileUrl(path));
  if (!response.ok) throw new Error("The audio could not be read");
  return (await response.blob()).slice(0, undefined, "audio/mp4");
}

/** The timer's last value for each recording stopped here, its length until the
 *  audio can be read. */
const recorded = new Map<string, number>();

export function Recording({ doc, open: initiallyOpen = false, named = true }: { doc: DocumentRecord; open?: boolean; named?: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [open, setOpen] = useState(initiallyOpen);
  // Decoding a long lecture takes a lot of memory, so it waits to be played.
  const [lazy] = useState(needsDecoding);
  const [asked, setAsked] = useState<string>();
  const wantsPlay = useRef(false);
  const content = doc.contentId ?? doc.id;
  const [source, setSource] = useState<{ content: string; url: string }>();
  const url = source?.content === content ? source.url : undefined;
  const load = !lazy || asked === content;
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  const status = useLectureStatus();
  const { data: docs } = useDocuments();
  // Until it is saved to Files there is nothing to play.
  const filed = !docs || docs.some(other => other.id === doc.id);
  const recording = status?.active?.id === doc.id ? status.active : null;
  if (recording) recorded.set(doc.id, recording.seconds);
  const ready = doc.available && filed;
  const stated = useQuery({
    queryKey: ["recording-seconds", doc.id, content],
    queryFn: () => call<number | null>("recording_seconds", { documentId: doc.id }),
    enabled: lazy && ready,
  }).data;
  const total = (lazy && !url ? stated : length) || recorded.get(doc.id) || 0;
  const transcript = useQuery({
    queryKey: ["recording-transcript", doc.id],
    queryFn: () => call<Transcript | null>("recording_transcript", { documentId: doc.id }),
    // It arrives from the background worker here, or by sync from elsewhere,
    // which can also add voices or take deleted parts out.
    refetchInterval: ({ state }) => state.data ? 10_000 : 3000,
  }).data;

  const viewKey = ["recording-view", doc.id];
  const view = useQuery({
    queryKey: viewKey,
    queryFn: () => call<TranscriptView | null>("recording_view", { documentId: doc.id })
      .then(view => Array.isArray(view?.hidden) ? view : showEverything),
    refetchInterval: 10_000,
  }).data ?? showEverything;
  const setView = (next: TranscriptView) => {
    queryClient.setQueryData(viewKey, next);
    void call("recording_set_view", { documentId: doc.id, view: next })
      .catch(() => queryClient.invalidateQueries({ queryKey: viewKey }));
  };
  const [openChats, setOpenChats] = useState<ReadonlySet<number>>(new Set());

  const progress = useRecordingProgress(doc.id, transcript === null);
  // The last lines stay up while the finished transcript is read.
  const partial = useRef<Transcript["lines"]>(undefined);
  if (progress?.lines.length) partial.current = progress.lines;
  const lines = transcript?.lines ?? partial.current ?? [];
  const skipped = useMemo(() => transcript ? skippedRanges(transcript, view, openChats) : [], [transcript, view, openChats]);
  const skip = () => {
    const element = audio.current;
    if (!element || element.paused) return;
    const at = element.currentTime * 1000;
    const range = skipped.find(([start, end]) => at >= start && at < end - 20);
    if (range) element.currentTime = range[1] / 1000;
  };
  // Time updates alone would let a quarter of a second of a hidden part through.
  useEffect(() => {
    if (!playing || !skipped.length) return;
    const timer = window.setInterval(skip, 50);
    return () => window.clearInterval(timer);
  });

  // Deleting a part moves what follows it, and the position with it.
  const cuts = transcript ? JSON.stringify(transcript.cuts ?? []) : undefined;
  const seen = useRef(cuts);
  useEffect(() => {
    const before = seen.current;
    if (cuts === undefined) return;
    seen.current = cuts;
    if (before === undefined || before === cuts) return;
    const next = keptPosition(at * 1000, JSON.parse(before), JSON.parse(cuts)) / 1000;
    setAt(next);
    if (audio.current?.readyState) audio.current.currentTime = next;
  }, [cuts]);

  useEffect(() => {
    if (!ready || !load) return;
    let mounted = true;
    let created: string | undefined;
    setFailed(false);
    void readRecording(doc.id, content).then(blob => {
      if (!mounted) return;
      setSource({ content, url: created = URL.createObjectURL(blob) });
    }).catch(() => { if (mounted) setFailed(true); });
    return () => {
      mounted = false;
      setPlaying(false);
      if (!created) return;
      setSource(undefined);
      URL.revokeObjectURL(created);
    };
  }, [ready, load, content, doc.id]);

  const downloaded = status?.models.some(model => model.id === status.model && model.downloaded);
  const waiting = !status ? (isNativeHost() || hasWebShell() ? "The transcript appears after your desktop syncs" : "No transcript yet")
    : !status.enabled ? "No transcript. Turn on lecture recording in Settings to make one."
    : !downloaded ? "The transcript will be made once the speech model is downloaded."
    : recording ? "The transcript appears as you speak."
    : progress ? null : "Transcribing…";
  const state = !transcript && status?.enabled && downloaded ? progress?.state : undefined;
  const playWhenLoaded = () => {
    wantsPlay.current = true;
    setAsked(content);
  };
  const play = (ms: number) => {
    const element = audio.current;
    if (element && url) {
      element.currentTime = ms / 1000;
      void element.play();
    } else if (lazy && ready) {
      setAt(ms / 1000);
      playWhenLoaded();
    }
  };
  // Cutting waits until nothing is still reading the recording.
  const canDelete = canRecordLectures() && !!status && !recording && !status.pending.includes(doc.id) && doc.available;

  return (
    <div data-recording={doc.id} className="my-1 flex flex-col items-start gap-1 text-base">
      {named && <span className="text-sm font-medium">{documentDisplayName(doc.name)}</span>}
      {!doc.available ? <span className="text-sm text-muted-foreground">{doc.updating ? "Updating…" : "Downloading…"}</span>
        : failed ? <span className="text-sm text-muted-foreground">This recording could not be played.</span>
        : <div className="flex w-full max-w-md items-center gap-2">
            <audio key={content} ref={audio} preload="metadata" src={url}
              onLoadedMetadata={event => {
                const element = event.currentTarget;
                // A deletion at the end can leave the position past the new length.
                if (at) element.currentTime = Math.min(at, element.duration);
                if (wantsPlay.current) { wantsPlay.current = false; void element.play(); }
              }}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
              onTimeUpdate={event => { skip(); setAt(event.currentTarget.currentTime); }}
              onDurationChange={event => {
                setLength(event.currentTarget.duration || 0);
                if (event.currentTarget.duration) recorded.delete(doc.id);
              }} />
            <ToolButton type="button" label={playing ? "Pause" : "Play"} disabled={!url && !(lazy && ready && !load)} onClick={() => {
              if (!url) return playWhenLoaded();
              const element = audio.current!;
              if (element.paused) void element.play(); else element.pause();
            }}>{playing ? <Pause /> : <Play />}</ToolButton>
            <input type="range" aria-label="Position" min={0} max={total} step="any" value={at} disabled={!url || !length}
              onChange={event => { audio.current!.currentTime = Number(event.target.value); }}
              className="recording-position min-w-0 flex-1 cursor-pointer"
              style={{ "--played": `${total ? (at / total) * 100 : 0}%` } as CSSProperties} />
            <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{clock(at)} / {clock(recording?.seconds ?? total)}</span>
          </div>}
      {/* The progress shares the toggle's row, so it never moves the lines. */}
      <div className="flex h-7 flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
        <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
          className="flex cursor-pointer items-center gap-1 rounded hover:text-foreground">
          <ChevronRight aria-hidden className={cn("size-4", open && "rotate-90")} />
          Transcript
        </button>
        {state && <span role="status" className="tabular-nums">{
          state === "recording" ? "Recording"
            : state === "queued" ? "Waiting for another recording"
            : state === "failed" ? "Transcription failed"
            : `Transcribing ${progress!.percent}%`}</span>}
        {state === "failed" && <Button type="button" variant="secondary" size="sm" className="h-6"
          onClick={() => void lectureCommand("recording_retry", { documentId: doc.id })
            .then(() => queryClient.invalidateQueries({ queryKey: ["recording-progress", doc.id] }))}>Try again</Button>}
        {transcript && canFilter(transcript) && <label className="flex cursor-pointer items-center gap-1.5">
          <Switch checked={view.lecturerOnly} onCheckedChange={lecturerOnly => { setOpenChats(new Set()); setView({ ...view, lecturerOnly }); }} />
          Lecturer only
        </label>}
        {view.hidden.length > 0 && <Button type="button" variant="secondary" size="sm" className="h-6"
          onClick={() => setView(showEverything)}>Show everything</Button>}
      </div>
      {open && (lines.length
          ? <TranscriptLines documentId={doc.id} transcript={transcript ?? { lines }} view={view} onView={setView}
              open={openChats} onPlay={play} canDelete={canDelete && !!transcript}
              onToggle={chat => setOpenChats(chats => {
                const next = new Set(chats);
                if (!next.delete(chat)) next.add(chat);
                return next;
              })} />
          : <span className="text-sm text-muted-foreground">{transcript ? "No speech was found." : state === "failed" ? null : waiting}</span>)}
    </div>
  );
}

/** Using the player must not put the caret in the note, which on touch brings
 *  up the keyboard. A pointer still has to drag the slider and select lines. */
function keepEditorBlurred(event: MouseEvent) {
  const target = event.target as Element;
  if (!target.closest("input") && (isNativeHost() || target.closest("button, label"))) event.preventDefault();
}

/** A recording pasted into a note, played with its transcript and filters. */
export function NoteRecording({ documentId, name }: { documentId: string; name: string }) {
  const { data: docs } = useDocuments();
  const doc = docs?.find(doc => doc.kind === "recording" && doc.id === documentId);
  if (!doc) return <span className="text-sm text-muted-foreground">{name}</span>;
  // Full width but inline, so the node's invisible text adds no line below.
  return <span className="inline-flex w-full flex-col align-bottom" onMouseDown={keepEditorBlurred}><Recording doc={doc} /></span>;
}
