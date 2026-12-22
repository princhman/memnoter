import { CheckCircle2, Clock, Layers } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./ui/button";
import type { DailyLimit } from "@/lib/card-sync";
import { formatInterval } from "@/lib/fsrs";

export function NoCards({ onImport }: { onImport?: () => void }) {
  return (
    <div className="grid justify-items-center gap-3 text-center">
      <Layers className="size-10 text-muted-foreground" />
      <h1 className="text-2xl font-semibold">No cards yet</h1>
      <p className="text-muted-foreground">Write <code className="whitespace-nowrap rounded-md bg-muted px-1.5 py-0.5 text-sm text-foreground">question :: answer</code> on a line in a note.</p>
      {onImport && <Button variant="secondary" className="mt-2" onClick={onImport}>Import cards</Button>}
    </div>
  );
}

export function ReviewStatus({ nextDueAt, now, reviewed, incomplete, held = false, dailyLimit, children }: {
  // The next card is the other side of a two-way card, which waits.
  held?: boolean;
  nextDueAt: number | null;
  now: number;
  reviewed: number;
  incomplete: boolean;
  dailyLimit?: DailyLimit;
  children?: ReactNode;
}) {
  const waiting = [
    dailyLimit?.new ? `${dailyLimit.new.toLocaleString()} new ${dailyLimit.new === 1 ? "card" : "cards"}` : null,
    dailyLimit?.review ? `${dailyLimit.review.toLocaleString()} ${dailyLimit.review === 1 ? "review" : "reviews"}` : null,
  ].filter(Boolean).join(" and ");
  if (nextDueAt === null && waiting) return <div className="grid justify-items-center gap-3 text-center">
    <Clock className="size-10 text-muted-foreground" />
    <h1 className="text-2xl font-semibold">Daily limit reached</h1>
    <p className="text-muted-foreground">{waiting} waiting</p>
    {children}
  </div>;
  return (
    <div className="grid justify-items-center gap-3 text-center">
      {nextDueAt !== null ? (
        <>
          <Clock className="size-10 text-muted-foreground" />
          <h1 className="text-2xl font-semibold">Next card in {formatInterval(nextDueAt - now)}</h1>
          <p className="text-muted-foreground">{held ? "The other side of a two-way card waits 10 minutes." : "It shows here once it is due."}</p>
          {children}
        </>
      ) : (
        <>
          {!incomplete && <CheckCircle2 className="size-10 text-emerald-800 dark:text-emerald-400" />}
          <h1 className="text-2xl font-semibold">{incomplete ? "No due cards in checked notes" : "All caught up"}</h1>
          <p className="text-muted-foreground">
            {reviewed > 0
              ? `You reviewed ${reviewed} ${reviewed === 1 ? "card" : "cards"}.`
              : "No cards are due right now."}
          </p>
          {children}
        </>
      )}
    </div>
  );
}

export function UnindexedNotes({ notes, onOpen }: {
  notes: { id: string; name: string }[];
  onOpen: (moduleId: string) => void;
}) {
  return (
    <section className="rounded-lg bg-muted/50 p-4 text-sm" aria-label="Notes awaiting card indexing">
      <p>Review is incomplete: {notes.length} {notes.length === 1 ? "note" : "notes"} could not be checked for cards. Open each note below to include its cards, then return to review.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {notes.map(note => (
          <Button key={note.id} title={note.name || "Untitled note"} variant="outline" className="max-w-full pointer-coarse:min-h-11" onClick={() => onOpen(note.id)}>
            <span className="truncate">Open {note.name || "Untitled note"}</span>
          </Button>
        ))}
      </div>
    </section>
  );
}


export function StudyFinished({ reviewed, onLeave }: { reviewed: number; onLeave: () => void }) {
  return <div className="grid justify-items-center gap-3 text-center">
    <CheckCircle2 className="size-10 text-emerald-800 dark:text-emerald-400" />
    <h1 className="text-2xl font-semibold">Study session finished</h1>
    <p className="text-muted-foreground">{reviewed.toLocaleString()} {reviewed === 1 ? "card" : "cards"} studied</p>
    <Button variant="secondary" className="mt-2" onClick={onLeave}>Return to review</Button>
  </div>;
}
