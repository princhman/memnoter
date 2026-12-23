import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { menuPopupClass } from "./ui/surface";

const LIMIT = 100;
const COMMON_TOTALS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const choice = "size-9 text-sm tabular-nums any-pointer-coarse:size-11 any-pointer-coarse:text-base";

/** The score under an answer. It opens the marks to choose from, after asking
 *  once what the part is out of. */
export function WorksheetMark({ label, score, maximum, error, onChange }: {
  label: string; score?: [number, number]; maximum?: number; error?: string; onChange: (outOf: number, marks: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [choosingTotal, setChoosingTotal] = useState(false);
  const [other, setOther] = useState("");
  const outOf = score?.[1] ?? maximum;
  const asking = choosingTotal || outOf === undefined;
  const chooseTotal = (total: number) => {
    if (!Number.isInteger(total) || total < 1 || total > LIMIT) return;
    setChoosingTotal(false); setOther("");
    onChange(total, score && score[0] <= total ? score[0] : null);
  };
  const choices = asking ? COMMON_TOTALS : Array.from({ length: outOf + 1 }, (_, marks) => marks);
  return <div className="mt-1.5 flex flex-col items-end">
    <Popover.Root open={open} onOpenChange={next => { setOpen(next); if (next) { setChoosingTotal(false); setOther(""); } }}>
      <Popover.Trigger render={<Button variant="secondary" className="h-8 min-w-16 rounded-full px-3.5 text-sm tabular-nums any-pointer-coarse:h-11 any-pointer-coarse:min-w-20 any-pointer-coarse:text-base" />}
        aria-label={score ? `${label}: ${score[0]} of ${score[1]} marks` : `Mark ${label}`}>
        {outOf === undefined ? "Mark" : <span><span className={score ? "font-semibold" : "text-muted-foreground"}>{score?.[0] ?? "–"}</span><span className="text-muted-foreground"> / {outOf}</span></span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} collisionPadding={8} className="isolate z-50">
          <Popover.Popup className={cn(menuPopupClass, "p-1.5")}>
            <div role="group" aria-label={`${asking ? "Total marks" : "Marks"} for ${label}`}>
              <div className="flex items-center justify-between pb-1 pl-2 text-sm text-muted-foreground">
                <Popover.Title className="py-1.5 font-normal">{asking ? "Worth how many marks?" : "Marks"}</Popover.Title>
                {!asking && <Button variant="ghost" className="h-8 px-2 font-normal text-muted-foreground any-pointer-coarse:h-11" aria-label={`Out of ${outOf}. Change total`} onClick={() => setChoosingTotal(true)}>out of {outOf}</Button>}
              </div>
              <div className="grid w-max gap-0.5" style={{ gridTemplateColumns: `repeat(${Math.min(5, choices.length)}, auto)` }}>
                {choices.map(value => asking
                  ? <Button key={value} variant="ghost" className={choice} aria-label={`Out of ${value}`} onClick={() => chooseTotal(value)}>{value}</Button>
                  : <Button key={value} variant={score?.[0] === value ? "default" : "ghost"} className={choice} aria-label={`${value} of ${outOf} marks`} aria-pressed={score?.[0] === value}
                    onClick={() => { onChange(outOf!, score?.[0] === value ? null : value); setOpen(false); }}>{value}</Button>)}
              </div>
              {asking && <form className="pt-1" onSubmit={event => { event.preventDefault(); chooseTotal(Number(other)); }}>
                <Input inputMode="numeric" enterKeyHint="done" aria-label="Other total" placeholder={`Other, up to ${LIMIT}`} value={other} maxLength={3}
                  className="h-9 w-full any-pointer-coarse:h-11 any-pointer-coarse:text-base" onChange={event => setOther(event.target.value.replace(/\D/g, ""))} />
              </form>}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">Couldn't save the marks: {error}</p>}
  </div>;
}
