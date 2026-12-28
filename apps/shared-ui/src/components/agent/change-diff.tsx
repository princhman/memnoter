import { memo } from "react";
import { diffLines } from "diff";
import type { ChangePreview } from "@/lib/agent/mcp";

export const ChangeDiff = memo(function ChangeDiff({ removes = "", adds = "", summary }: ChangePreview) {
  if (!removes && !adds) return <p className="text-sm text-muted-foreground">{summary}</p>;
  const lines = diffLines(removes, adds, { timeout: 40 }) ?? [
    { value: removes, removed: true, added: false }, { value: adds, added: true, removed: false },
  ];
  return <div aria-label="Changes" role="group" className="max-h-56 min-w-0 overflow-auto rounded-lg text-sm select-text">
    {lines.map((part, index) => {
      if (!part.added && !part.removed) return <div key={index} className="px-2 text-xs text-muted-foreground">…</div>;
      return <div key={index} className={part.added ? "bg-green-500/10 text-green-800 dark:text-green-300" : "bg-destructive/10 text-destructive"}>
        {part.value.replace(/\n$/, "").split("\n").map((line, n) =>
          <div key={n} className="flex gap-2 px-2 py-0.5">
            <span className="font-mono select-none">{part.added ? "+" : "−"}</span>
            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{line}</span>
          </div>)}
      </div>;
    })}
  </div>;
});
