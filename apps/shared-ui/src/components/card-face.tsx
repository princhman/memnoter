import { AudioControl } from "./audio-control";
import { audioLabel, mediaAlt } from "@/lib/card-audio";
import { replayAudio, stopAudio } from "@/lib/audio-playback";
import { appStore } from "@/lib/store";
import { highlightColor } from "@/lib/highlight";
import { renderLatex } from "@/lib/latex-render";
import { validatedOcclusionPair } from "@/lib/occlusion-face-validation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { call as invoke, fileUrl as convertFileSrc, isWebHost } from "../lib/backend.ts";
import { MaskShape } from "@/components/occlusion-editor";
import { targetsOf, validMasks, type OcclusionFace } from "@/lib/occlusion";
import type { CardKind, Segment, CardPayload } from "@/lib/cards";
import { cn } from "@/lib/utils";
import { useSelector } from "@tanstack/react-store";
import { FILE_DOWNLOAD_MESSAGE, isFileNotDownloaded, requestSyncedFile, syncedFilesStore } from "@/lib/sync/file-requests";
import { useSyncedImageUrl } from "@/lib/synced-image";
import { ImagePreviewDialog } from "@/components/image-actions-menu";

const MARK_TAGS: Record<string, keyof HTMLElementTagNameMap> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
  code: "code",
  highlight: "mark",
};

function TexMath({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = renderLatex(tex, display);
  // A wide display equation can scroll independently of the card and its controls.
  return <span className={display ? "block overflow-x-auto [&>.katex-display]:min-w-max" : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}

// Another cloze of the card's text: hidden like the one asked, but a click
// shows it, and hides it again, without showing the answer.
function HiddenCloze({ children }: { children: Segment[] }) {
  const [shown, setShown] = useState(false);
  const hasMedia = children.some(segment => segment.type === "image");
  return (
    <span>
      <button
        type="button"
        aria-pressed={shown}
        aria-label={shown && !hasMedia ? undefined : shown ? "Hide this cloze" : "Show this cloze"}
        className="mx-0.5 inline-block min-w-12 max-w-[calc(100%-0.25rem)] cursor-pointer rounded-md bg-muted px-2 text-center text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground aria-pressed:text-foreground [overflow-wrap:anywhere]"
        // Keep focus off it, so Space still shows the answer.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setShown((value) => !value)}
      >
        {shown && !hasMedia ? <Segments segments={children} /> : "[…]"}
      </button>
      {shown && hasMedia && <Segments segments={children} />}
    </span>
  );
}

type AudioSegment = Extract<Segment, { type: "image" }>;

function audibleSegments(segments: Segment[]): AudioSegment[] {
  return segments.flatMap(segment => {
    if (segment.type === "image" && audioLabel(segment.alt)) return [segment];
    if (segment.type === "block" || segment.type === "cloze") return audibleSegments(segment.children);
    return [];
  });
}

function audioOrder(segments: Segment[]) {
  const clips = audibleSegments(segments);
  return new Map(clips.length > 1 ? clips.map((clip, index) => [clip, index + 1]) : []);
}

function Segments({ segments, order = audioOrder(segments) }: {
  segments: Segment[]; order?: ReadonlyMap<AudioSegment, number>;
}) {
  return segments.map((segment, index) => {
    switch (segment.type) {
      case "math":
        return <span key={index} className={segment.highlightColor ? "note-highlight" : undefined} data-color={segment.highlightColor ? highlightColor(segment.highlightColor) : undefined}><TexMath tex={segment.tex} display={segment.display} /></span>;
      case "break":
        return <br key={index} />;
      case "image": {
        const audio = audioLabel(segment.alt);
        const key = `${index}:${segment.fileId}`;
        return audio ? <AudioControl key={key} fileId={segment.fileId} mime={audio.mime} number={order.get(segment)} />
          : <ReviewImage key={key} fileId={segment.fileId} alt={mediaAlt(segment.alt)} />;
      }
      case "block":
        return (
          <div
            key={index}
            className="cloze-note-block"
            style={segment.depth ? { paddingLeft: `min(${segment.depth * 1.5}em, 40%)` } : undefined}
          >
            {segment.marker !== undefined && (
              <span className="cloze-note-marker" aria-hidden="true">
                {segment.marker === "bullet" ? "" : `${segment.marker}.`}
              </span>
            )}
            <Segments segments={segment.children} order={order} />
          </div>
        );
      case "blank":
        return (
          <span
            key={index}
            className="mx-0.5 inline-block min-w-12 rounded-md bg-cloze-bg px-2 text-center text-cloze"
          >
            […]
          </span>
        );
      case "hidden":
        return <HiddenCloze key={index}>{segment.children}</HiddenCloze>;
      case "cloze":
        return (
          <span key={index} className="rounded-md bg-cloze-bg px-1 font-medium text-cloze">
            <Segments segments={segment.children} order={order} />
          </span>
        );
      case "text": {
        let node: ReactNode = segment.text;
        for (const mark of segment.marks ?? []) {
          const Tag = MARK_TAGS[mark];
          if (mark === "highlight") node = <mark className="note-highlight" data-color={highlightColor(segment.highlightColor)}>{node}</mark>;
          else if (Tag) node = <Tag>{node}</Tag>;
        }
        return <span key={index}>{node}</span>;
      }
    }
  });
}

function ReviewImage({ fileId, alt }: { fileId: string; alt: string }) {
  const image = useSyncedImageUrl("review-image", fileId);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (image.isError || failed) return <span role="status" className="block text-sm text-muted-foreground">Image unavailable</span>;
  if (!image.data) return <span role="status" className="block text-sm text-muted-foreground">Loading image…</span>;
  const label = alt || "Card image";
  return <>
    <button type="button" className="my-1 block max-w-full cursor-zoom-in rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
      aria-label={`Open image full screen: ${label}`} onClick={() => setOpen(true)}>
      <img src={image.data} alt={label} className="review-face-image block max-w-full object-contain" onError={() => setFailed(true)} />
    </button>
    {open && <ImagePreviewDialog open={open} onOpenChange={setOpen} src={image.data} alt={label} />}
  </>;
}

// Renders one side of a card. Each kind decides what its front and back hold;
// image occlusion adds its own case here.
export function CardFace({
  kind,
  front,
  back,
  revealed,
  revealedSteps = 0,
  imageSrc,
  onImageReady,
  reviewAudio = false,
}: {
  kind: CardKind;
  front: CardPayload;
  back: CardPayload;
  revealed: boolean;
  revealedSteps?: number;
  imageSrc?: string;
  onImageReady?: (ready: boolean) => void;
  reviewAudio?: boolean;
}) {
  if (kind === "occlusion") {
    const pair = validatedOcclusionPair(front, back);
    if (!pair) return <p role="alert" className="text-sm text-destructive">This image card has invalid masks. Open its note to repair it.</p>;
    const face = pair[revealed ? 1 : 0];
    return imageSrc ? <OcclusionImage face={face} src={imageSrc} /> : <OcclusionReview key={face.fileId} face={face} onReady={onImageReady} />;
  }
  if (!Array.isArray(front) || !Array.isArray(back)) return <p role="alert" className="text-sm text-destructive">This card has an unsupported payload. Open its note to repair it.</p>;
  return <TextCardFace {...{ kind, front, back, revealed, revealedSteps, reviewAudio }} />;
}

function TextCardFace({ kind, front, back, revealed, revealedSteps, reviewAudio }: {
  kind: CardKind; front: Segment[]; back: Segment[]; revealed: boolean; revealedSteps: number; reviewAudio: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const autoplay = useSelector(appStore, state => state.autoplayAudio);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !reviewAudio) return;
    const clips = (selector: string) => Array.from(element.querySelectorAll<HTMLAudioElement>(`${selector} audio[data-card-audio]`));
    const currentSide = () => clips(kind === "cloze" ? "[data-cloze-face]" : kind === "list" && revealedSteps
      ? "[data-review-step]" : `[data-review-side="${revealed ? "back" : "front"}"]`);
    let active = true;
    if (autoplay) {
      let queue = currentSide();
      if (kind === "list" && revealedSteps) queue = clips(`[data-review-step="${revealedSteps}"]`);
      if (kind === "cloze" && revealed) {
        const alreadyVisible = new Map<string, number>();
        for (const { fileId } of audibleSegments(front)) {
          alreadyVisible.set(fileId, (alreadyVisible.get(fileId) ?? 0) + 1);
        }
        queue = queue.filter(clip => {
          const id = clip.dataset.cardAudio!;
          const remaining = alreadyVisible.get(id) ?? 0;
          alreadyVisible.set(id, Math.max(0, remaining - 1));
          return remaining === 0;
        });
      }
      // All child media refs are committed before their loading effects run.
      queueMicrotask(() => { if (active && !document.hidden) replayAudio(element, queue); });
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.altKey || event.ctrlKey || event.key.toLowerCase() !== "r") return;
      if ((event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      const queue = currentSide();
      if (!queue.length) return;
      event.preventDefault();
      replayAudio(element, queue);
    };
    const onVisibility = () => { if (document.hidden) stopAudio(element); };
    const onPageHide = () => stopAudio(element);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      stopAudio(element);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [autoplay, front, kind, revealed, revealedSteps, reviewAudio]);
  const text = "card-face min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-xl leading-relaxed sm:text-2xl";
  switch (kind) {
    case "list": {
      const order = audioOrder(revealed ? back : back.slice(0, revealedSteps));
      return <div ref={root} className="grid grid-cols-1 gap-7">
        <div data-review-side="front" className={text}><Segments segments={front} /></div>
        <div className={text}>{back.map((step, index) =>
          <div key={index} data-review-step={index + 1}>
            {revealed || index < revealedSteps ? <Segments segments={[step]} order={order} />
              : <div className="my-2 rounded-md bg-muted px-3 text-muted-foreground">{index + 1}. […]</div>}
          </div>,
        )}</div>
        <p className="text-sm text-muted-foreground">{Math.min(revealedSteps, back.length)}/{back.length} revealed · Grade once after the last item</p>{/* lint-allow: middle-dot (approved PRI-334 labels) */}
      </div>;
    }
    case "basic":
      return (
        <div ref={root} className="grid grid-cols-1 gap-7">
          <div className="grid grid-cols-1 gap-3">
            <div data-review-side="front" className={text}>
              <Segments segments={front} />
            </div>
          </div>
          {revealed && (
            <div className="grid grid-cols-1 gap-7">
              <hr className="mx-auto w-1/3 border-border/70" />
              <div data-review-side="back" className={text}>
                <Segments segments={back} />
              </div>
            </div>
          )}
        </div>
      );
    case "cloze":
      return (
        <div ref={root} data-cloze-face="" className={text}>
          <Segments segments={revealed ? back : front} />
        </div>
      );
    default:
      return (
        <div className={cn(text, "text-muted-foreground")}>
          This card type is not supported yet.
        </div>
      );
  }
}

function OcclusionReview({ face, onReady }: { face: OcclusionFace; onReady?: (ready: boolean) => void }) {
  const [loaded, setLoaded] = useState(false);
  useLayoutEffect(() => { onReady?.(loaded); }, [loaded, onReady]);
  const [asset, setAsset] = useState<{ fileId: string; src?: string; failed?: boolean; waiting?: boolean }>();
  // An image from another device may still be downloading; look again when one arrives.
  const syncedFiles = useSelector(syncedFilesStore, (state) => state.version);
  useEffect(() => {
    if (loaded) return;
    let active = true;
    void invoke<string>("resolve_card_image", { fileId: face.fileId }).then(path => {
      if (active) setAsset({ fileId: face.fileId, src: convertFileSrc(path) });
    }).catch(error => {
      if (!active) return;
      const waiting = isWebHost() && isFileNotDownloaded(error);
      setAsset({ fileId: face.fileId, failed: !waiting, waiting });
      requestSyncedFile(face.fileId);
    });
    return () => { active = false; };
  }, [face.fileId, syncedFiles, loaded]);
  if (asset?.fileId !== face.fileId) return <p role="status" className="text-sm text-muted-foreground">Loading image…</p>;
  if (asset.waiting) return <p role="status" className="text-sm text-muted-foreground">{FILE_DOWNLOAD_MESSAGE}</p>;
  if (asset.failed || face.version !== 1) return <p role="alert" className="text-sm text-destructive">Image unavailable. Open the source note to check or remove the image.</p>;
  return <OcclusionImage face={face} src={asset.src!} onLoad={() => setLoaded(true)} onError={() => {
    setLoaded(false);
    setAsset({ fileId: face.fileId, failed: true });
  }} />;
}

// The asked masks cover their answer until it is shown, then are outlined.
// The other masks stay covered too, and a click shows or covers one, for
// context; once the answer is shown they are all uncovered.
function OcclusionImage({ face, src, onLoad, onError }: { face: OcclusionFace; src: string; onLoad?: () => void; onError?: () => void }) {
  const [peeked, setPeeked] = useState<Set<string>>(new Set());
  const targets = new Set(targetsOf(face));
  const masks = validMasks(face.masks);
  const toggle = (id: string) => setPeeked(current => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <div className="occlusion-frame">
    <img src={src} alt="Occlusion review image" onLoad={onLoad} onError={onError} />
    <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-label={face.revealed ? "Answer outlined" : "Answer hidden"}>
      {masks.map(mask => targets.has(mask.id)
        ? <MaskShape key={mask.id} mask={mask} className={face.revealed ? "occlusion-answer" : "occlusion-target"} vectorEffect="non-scaling-stroke" />
        : !face.revealed && <MaskShape
            key={mask.id}
            mask={mask}
            role="button"
            tabIndex={0}
            onKeyDown={event => {
              if (event.key !== " " && event.key !== "Enter") return;
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) toggle(mask.id);
            }}
            aria-label={peeked.has(mask.id) ? "Cover this area" : "Show this area"}
            // Keep focus off it, so Space still shows the answer.
            onMouseDown={event => event.preventDefault()}
            className={cn("occlusion-other", peeked.has(mask.id) && "is-peeked")}
            vectorEffect="non-scaling-stroke"
            onClick={() => toggle(mask.id)}
          />)}
    </svg>
  </div>;
}
