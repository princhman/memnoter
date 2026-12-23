import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const LIMIT = 100;
const COMMON_TOTALS = [1, 2, 3, 4, 5, 6];
const choice = "h-8 min-w-8 px-1.5 text-sm tabular-nums any-pointer-coarse:h-11 any-pointer-coarse:min-w-11";

/** One tap marks a part. What it is out of is asked once, then remembered. */
export function WorksheetMark({ label, score, maximum, error, onChange }: {
  label: string; score?: [number, number]; maximum?: number; error?: string; onChange: (outOf: number, marks: number | null) => void;
}) {
  const [choosingTotal, setChoosingTotal] = useState(false);
  const [other, setOther] = useState("");
  const outOf = score?.[1] ?? maximum;
  const chooseTotal = (total: number) => {
    if (!Number.isInteger(total) || total < 1 || total > LIMIT) return;
    setChoosingTotal(false); setOther("");
    onChange(total, score && score[0] <= total ? score[0] : null);
  };
  const asking = choosingTotal || outOf === undefined;
  return <div className="mt-1">
    <div role="group" aria-label={`${asking ? "Total marks" : "Marks"} for ${label}`} className="flex min-h-9 flex-wrap items-center gap-0.5">
      <span className="mr-1.5 w-12 shrink-0 text-sm text-muted-foreground">{asking ? "Out of" : "Marks"}</span>
      {asking ? <>
        {COMMON_TOTALS.map(total => <Button key={total} variant="ghost" className={choice} aria-label={`Out of ${total}`} onClick={() => chooseTotal(total)}>{total}</Button>)}
        <form onSubmit={event => { event.preventDefault(); chooseTotal(Number(other)); }}>
          <Input inputMode="numeric" enterKeyHint="done" aria-label="Other total" placeholder="Other" value={other} maxLength={3}
            className="h-8 w-16 any-pointer-coarse:h-11 any-pointer-coarse:text-base"
            onChange={event => setOther(event.target.value.replace(/\D/g, ""))} onBlur={() => chooseTotal(Number(other))} />
        </form>
      </> : <>
        {Array.from({ length: outOf + 1 }, (_, marks) => <Button key={marks} variant={score?.[0] === marks ? "default" : "ghost"} className={choice}
          aria-label={`${marks} of ${outOf} marks`} aria-pressed={score?.[0] === marks}
          onClick={() => onChange(outOf, score?.[0] === marks ? null : marks)}>{marks}</Button>)}
        <Button variant="ghost" className={cn(choice, "ml-auto px-2 text-muted-foreground")} aria-label={`Out of ${outOf}. Change total`} onClick={() => setChoosingTotal(true)}>out of {outOf}</Button>
      </>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">Couldn't save the marks: {error}</p>}
  </div>;
}
