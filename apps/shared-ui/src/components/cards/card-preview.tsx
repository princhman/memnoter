import { useQuery } from "@tanstack/react-query";
import { ImageIcon, Network, Sigma, Volume2 } from "lucide-react";
import { Fragment, memo, type ReactNode } from "react";
import { cardHistory, type BrowseCard } from "@/lib/card-state";
import type { CardPayload, Segment } from "@/lib/cards";
import { formatInterval, GRADES } from "@/lib/fsrs";
import { renderLatex } from "@/lib/latex-render";
import { CardFace } from "../card-face";
import type { StoredCard } from "@/lib/fsrs";
import "./card-browser.css";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dateShort = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const days = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const dayMs = 86_400_000;

export const browseDate = (value: number) => value ? date.format(value) : "";
// The year only when it is not this one.
export function browseShortDate(value: number, now: number) {
  if (!value) return "";
  return (new Date(value).getFullYear() === new Date(now).getFullYear() ? dateShort : date).format(value);
}
export const browseInterval = (value: number) => value ? `${days.format(value)}d` : "";
// FSRS counts 1 to 10; shown as 0% to 100%, as Statistics does.
export const browseDifficulty = (value: number) => value ? `${Math.round((value - 1) / 9 * 100)}%` : "";

function usableMath(tex: string) {
  const html = renderLatex(tex);
  return html.startsWith('<span class="katex-error"') ? undefined : html;
}

// A formula stacked over several lines is taller than a row; a one-line one,
// even if the note sets it apart, still fits inline.
const tallMath = (tex: string) => /\\\\|\\begin\{|\\(?:infer|prooftree)\b/.test(tex);

const InlineMath = memo(function InlineMath({ tex }: { tex: string }) {
  // A one-line row names a tall formula instead of drawing it.
  if (tex.includes("{prooftree}")) return <span className="cards-media"><Network aria-hidden="true" />Proof tree</span>;
  if (tallMath(tex)) return <span className="cards-media"><Sigma aria-hidden="true" />Formula</span>;
  const html = usableMath(tex);
  return html ? <span className="cards-math" dangerouslySetInnerHTML={{ __html: html }} /> : <span aria-label="Equation">ƒ</span>;
});

// The presentation uses structural segments rather than serialised card data.
// Anki audio may still occur as an inline marker in an older imported face.
function compactPart(segment: Segment | { type: "audio" }): ReactNode {
  switch (segment.type) {
    case "block": return <> {segment.children.map(renderPart)} </>;
    case "cloze": return <span className="cards-cloze">{segment.children.map(renderPart)}</span>;
    case "blank":
    case "hidden": return <span className="cards-cloze" aria-label="Cloze blank">[…]</span>;
    case "break": return " ";
    case "math": return <InlineMath tex={segment.tex} />;
    case "image": {
      // Anki's media compatibility format stores audio as an image node.
      const alt = segment.alt?.replace(/^memnoter-cloze-back:/, "");
      if (alt?.startsWith("memnoter-audio:")) return compactPart({ type: "audio" });
      return <span className="cards-media"><ImageIcon aria-hidden="true" />{alt || "Image"}</span>;
    }
    case "audio": return <span className="cards-media"><Volume2 aria-hidden="true" />Audio</span>;
    case "text": return compactText(segment.text);
  }
}

function compactText(text: string) {
  if (!/\[sound:/i.test(text)) return text;
  return text.split(/(\[sound:[^\]\r\n]+\])/gi).map((part, index) =>
    /^\[sound:/i.test(part) ? <Fragment key={index}>{compactPart({ type: "audio" })}</Fragment> : part);
}

function renderPart(segment: Segment, index: number) {
  return <Fragment key={index}>{compactPart(segment)}</Fragment>;
}

export const CompactCardFace = memo(function CompactCardFace({ payload }: { payload: CardPayload }) {
  // Very old cards can still be plain strings. An indexed note supplies segments.
  if (typeof payload === "string") return compactText(payload);
  if (!Array.isArray(payload)) return payload && "fileId" in payload
    ? <span className="cards-media"><ImageIcon aria-hidden="true" />Image occlusion</span> : null;
  return payload.map(renderPart);
});

export function cardStateLabel(card: StoredCard, now: number) {
  if (card.metadata?.suspended) return "Suspended";
  if ((card.metadata?.buriedUntil ?? 0) > now) return "Buried";
  return card.state === 1 || card.state === 3 ? "Learning" : card.state === 2 ? "Review" : "New";
}

// A card's schedule and review history, in the Cards preview and Review.
export function CardDetails({ card, now }: { card: StoredCard; now: number }) {
  const history = useQuery({
    queryKey: ["card-browser", "history", card.id],
    queryFn: () => cardHistory(card.id),
    staleTime: Infinity,
  });
  const schedule = history.data?.schedule ?? card;
  return <>
    <section className="cards-preview-section">
      <h2>Schedule</h2>
      <dl>
        <dt>State</dt><dd>{cardStateLabel(schedule, now)}</dd>
        {/* Only learning steps are due at a time of day worth showing. */}
        <dt>Due</dt><dd>{schedule.state || schedule.metadata?.dueOverride ? (schedule.state === 1 || schedule.state === 3 ? time : date).format(schedule.dueAt) : "New card"}</dd>
        <dt>Interval</dt><dd>{browseInterval(schedule.scheduledDays) || "None"}</dd>
        <dt>Difficulty</dt><dd>{browseDifficulty(schedule.difficulty) || "None"}</dd>
        <dt>Reviews / lapses</dt><dd>{schedule.reps.toLocaleString()} / {schedule.lapses.toLocaleString()}</dd>
      </dl>
    </section>
    <section className="cards-preview-section">
      <h2>Review history</h2>
      {history.isError && <p className="text-sm text-muted-foreground">History could not be loaded.</p>}
      {history.data && (history.data.logs.length ? <table className="cards-history">
        <thead><tr><th>Date</th><th>Rating</th><th>Interval</th><th>Time</th></tr></thead>
        <tbody>{[...history.data.logs].reverse().map((log, index) => <tr key={`${log.reviewTime}:${index}`}>
          <td>{browseDate(log.reviewTime)}</td>
          <td>{GRADES.find(grade => grade.rating === log.rating)?.label}</td>
          <td>{log.scheduledDays > 0 ? formatInterval(log.scheduledDays * dayMs) : formatInterval(Math.max(0, log.dueAt - log.reviewTime))}</td>
          <td>{log.durationMs == null ? "…" : `${days.format(log.durationMs / 1000)}s`}</td>
        </tr>)}</tbody>
      </table> : <p className="text-sm text-muted-foreground">No reviews yet</p>)}
    </section>
  </>;
}

export function CardPreview({ card, now }: {
  card: BrowseCard;
  now: number;
}) {
  const source = [card.moduleName || "Untitled module", ...card.section.slice(-2)].join(" / ");
  return <aside className="cards-preview" aria-label="Card details">
    <div className="cards-preview-body app-scroll-container">
      <p className="text-xs leading-relaxed text-muted-foreground">{source}</p>
      <section className="cards-preview-faces" aria-label="Question and answer">
        {card.kind === "cloze" || card.kind === "occlusion" ? <>
          <CardFace kind={card.kind} front={card.front} back={card.back} revealed={false} />
          <CardFace kind={card.kind} front={card.front} back={card.back} revealed />
        </> : <CardFace kind={card.kind} front={card.front} back={card.back} revealed
          revealedSteps={Array.isArray(card.back) ? card.back.length : 0} />}
      </section>
      <CardDetails card={card} now={now} />
    </div>
  </aside>;
}
