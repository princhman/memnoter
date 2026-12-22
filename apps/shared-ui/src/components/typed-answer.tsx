import { useState, type Ref } from "react";
import { Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import { setNativeEditorHistory } from "@/lib/native-history";
import { compareAnswer } from "@/lib/typed-answer";

// A box nothing has been typed in has nothing of its own to undo, so the
// review's Undo and Redo still reach it from here.
export const UNTOUCHED_ANSWER = "[data-untouched-answer]";

export function TypedAnswer({ expected, revealed, onReveal, inputRef }: {
  expected: string; revealed: boolean; onReveal: () => void; inputRef: Ref<HTMLInputElement>;
}) {
  const [typed, setTyped] = useState("");
  const [untouched, setUntouched] = useState(true);
  if (!revealed) return <Input
    ref={inputRef}
    autoFocus
    className="h-10 shrink-0 text-center md:text-base"
    aria-label="Your answer"
    placeholder="Type the answer"
    autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
    data-untouched-answer={untouched ? "" : undefined}
    value={typed}
    onChange={event => {
      setTyped(event.target.value);
      if (untouched) {
        setUntouched(false);
        setNativeEditorHistory(false);
      }
    }}
    onKeyDown={event => {
      // Enter that picks a word from an input method is not an answer yet.
      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat) return;
      event.preventDefault();
      onReveal();
    }}
  />;
  if (!typed.trim()) return null;
  const result = compareAnswer(typed, expected);
  const row = "whitespace-pre-wrap [overflow-wrap:anywhere]";
  return <section aria-label="Your answer compared" className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 rounded-lg bg-muted/50 px-4 py-3 text-base">
    {result.correct ? <p className="col-span-2 flex items-start gap-2">
      <Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
      <span className={row}><span className="font-medium">Correct: </span>{result.typed.map(part => part.text).join("")}</span>
    </p> : <>
      <h3 className="text-xs text-muted-foreground">You typed</h3>
      <p className={row}>{result.typed.map((part, index) => part.match ? <span key={index}>{part.text}</span>
        : <del key={index} className="rounded-[3px] bg-destructive/15 text-destructive decoration-2">{part.text}</del>)}</p>
      <h3 className="text-xs text-muted-foreground">Answer</h3>
      <p className={row}>{result.expected.map((part, index) => part.match ? <span key={index}>{part.text}</span>
        : <ins key={index} className="rounded-[3px] bg-amber-500/20 font-semibold underline decoration-2 underline-offset-4">{part.text}</ins>)}</p>
    </>}
  </section>;
}
