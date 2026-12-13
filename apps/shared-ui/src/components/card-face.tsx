import { highlightColor } from "@/lib/highlight";
import { renderLatex } from "@/lib/latex-render";
import { validatedOcclusionPair } from "@/lib/occlusion-face-validation";
import { useEffect, useState, type ReactNode } from "react";
import { call as invoke, fileUrl as convertFileSrc, isWebHost } from "../lib/backend.ts";
import { MaskShape } from "@/components/occlusion-editor";
import { targetsOf, validMasks, type OcclusionFace } from "@/lib/occlusion";
import type { CardKind, Segment, CardPayload } from "@/lib/cards";
import { cn } from "@/lib/utils";
import { useSelector } from "@tanstack/react-store";
import { FILE_DOWNLOAD_MESSAGE, isFileNotDownloaded, requestSyncedFile, syncedFilesStore } from "@/lib/sync/file-requests";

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
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

// Another cloze of the card's text: hidden like the one asked, but a click
// shows it, and hides it again, without showing the answer.
function HiddenCloze({ children }: { children: Segment[] }) {
  const [shown, setShown] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={shown}
      aria-label={shown ? undefined : "Show this cloze"}
      className="mx-0.5 inline-block min-w-12 cursor-pointer rounded-md bg-muted px-2 text-center text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
      // Keep focus off it, so Space still shows the answer.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setShown((value) => !value)}
    >
      {shown ? <Segments segments={children} /> : "[…]"}
    </button>
  );
}

function Segments({ segments }: { segments: Segment[] }) {
  return segments.map((segment, index) => {
    switch (segment.type) {
      case "math":
        return <span key={index} className={segment.highlightColor ? "note-highlight" : undefined} data-color={segment.highlightColor ? highlightColor(segment.highlightColor) : undefined}><TexMath tex={segment.tex} display={segment.display} /></span>;
      case "break":
        return <br key={index} />;
      case "block":
        return (
          <div
            key={index}
            className="cloze-note-block"
            style={segment.depth ? { paddingLeft: `${segment.depth * 1.5}em` } : undefined}
          >
            {segment.marker !== undefined && (
              <span className="cloze-note-marker" aria-hidden="true">
                {segment.marker === "bullet" ? "" : `${segment.marker}.`}
              </span>
            )}
            <Segments segments={segment.children} />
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
            <Segments segments={segment.children} />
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

// Renders one side of a card. Each kind decides what its front and back hold;
// image occlusion adds its own case here.
export function CardFace({
  kind,
  front,
  back,
  revealed,
  revealedSteps = 0,
  imageSrc,
}: {
  kind: CardKind;
  front: CardPayload;
  back: CardPayload;
  revealed: boolean;
  revealedSteps?: number;
  imageSrc?: string;
}) {
  if (kind === "occlusion") {
    const pair = validatedOcclusionPair(front, back);
    if (!pair) return <p role="alert">This image card has invalid masks. Open its note to repair it.</p>;
    const face = pair[revealed ? 1 : 0];
    return imageSrc ? <OcclusionImage face={face} src={imageSrc} /> : <OcclusionReview face={face} />;
  }
  if (!Array.isArray(front) || !Array.isArray(back)) return <p role="alert">This card has an unsupported payload. Open its note to repair it.</p>;
  const text = "card-face min-w-0 whitespace-pre-wrap break-words text-xl leading-relaxed sm:text-2xl";
  switch (kind) {
    case "list":
      return <div className="grid gap-7"><div className={text}><Segments segments={front} /></div><div className={text}>{back.map((step, index) => <div key={index}>{revealed || index < revealedSteps ? <Segments segments={[step]} /> : <div className="my-2 rounded-md bg-muted px-3 text-muted-foreground">{index + 1}. […]</div>}</div>)}</div><p className="text-sm text-muted-foreground">{Math.min(revealedSteps, back.length)}/{back.length} revealed · Grade once after the last item</p></div>; // lint-allow: middle-dot (approved PRI-334 labels)
    case "basic":
      return (
        <div className="grid gap-7">
          <div className="grid gap-3">
            <div className={text}>
              <Segments segments={front} />
            </div>
          </div>
          {revealed && (
            <div className="grid gap-7">
              <hr className="mx-auto w-1/3 border-border/70" />
              <div className={text}>
                <Segments segments={back} />
              </div>
            </div>
          )}
        </div>
      );
    case "cloze":
      return (
        <div className={text}>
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

function OcclusionReview({ face }: { face: OcclusionFace }) {
  const [asset, setAsset] = useState<{ fileId: string; src?: string; failed?: boolean; waiting?: boolean }>();
  // An image from another device may still be downloading; look again when one arrives.
  const syncedFiles = useSelector(syncedFilesStore, (state) => state.version);
  useEffect(() => {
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
  }, [face.fileId, syncedFiles]);
  if (asset?.fileId !== face.fileId) return <p role="status">Loading image…</p>;
  if (asset.waiting) return <p role="status">{FILE_DOWNLOAD_MESSAGE}</p>;
  if (asset.failed || face.version !== 1) return <p role="alert">Image unavailable. Open the source note to check or remove the image.</p>;
  return <OcclusionImage face={face} src={asset.src!} onError={() => setAsset({ fileId: face.fileId, failed: true })} />;
}

// The asked masks cover their answer until it is shown, then are outlined.
// The other masks stay covered too, and a click shows or covers one, for
// context; once the answer is shown they are all uncovered.
function OcclusionImage({ face, src, onError }: { face: OcclusionFace; src: string; onError?: () => void }) {
  const [peeked, setPeeked] = useState<Set<string>>(new Set());
  const targets = new Set(targetsOf(face));
  const masks = validMasks(face.masks);
  const toggle = (id: string) => setPeeked(current => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <div className="occlusion-frame">
    <img src={src} alt="Occlusion review image" onError={onError} />
    <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-label={face.revealed ? "Answer outlined" : "Answer hidden"}>
      {masks.map(mask => targets.has(mask.id)
        ? <MaskShape key={mask.id} mask={mask} className={face.revealed ? "occlusion-answer" : "occlusion-target"} vectorEffect="non-scaling-stroke" />
        : !face.revealed && <MaskShape
            key={mask.id}
            mask={mask}
            role="button"
            aria-label={peeked.has(mask.id) ? "Cover this area" : "Show this area"}
            className={cn("occlusion-other", peeked.has(mask.id) && "is-peeked")}
            vectorEffect="non-scaling-stroke"
            onClick={() => toggle(mask.id)}
          />)}
    </svg>
  </div>;
}
