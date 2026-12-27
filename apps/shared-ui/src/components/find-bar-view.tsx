import { ToolButton } from "./ui/tool-button";
import { surfaceClass } from "./ui/surface";
import { action, formatKeys } from "@/lib/shortcuts";
import type { KeyboardEvent, RefObject, ReactNode } from "react";
import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, Regex, Replace, ReplaceAll, X, WholeWord } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/icon-tooltip";
export const findInputClass = "h-7 flex-1 rounded-md bg-muted px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:text-base";

export function FindMatchCount({ query, current, total, searching = false }: {
  query: string; current: number; total: number; searching?: boolean;
}) {
  const pending = query && searching;
  return (
    <span role="status" aria-atomic="true" className="min-w-12 shrink-0 whitespace-nowrap text-center text-xs text-muted-foreground tabular-nums">
      <span aria-hidden="true">{!query ? "" : pending ? "Searching…" : `${current}/${total}`}</span>
      <span className="sr-only">{!query ? "" : pending ? "Searching…" : total ? `Match ${current} of ${total}` : "No matches"}</span>
    </span>
  );
}

export function FindMatchButtons({ hasResults, goToPrevious, goToNext, pdf = false }: {
  hasResults: boolean; goToPrevious: () => void; goToNext: () => void; pdf?: boolean;
}) {
  return <>
    <ToolButton size="icon-xs" side="bottom" label={pdf ? "Previous PDF match" : "Previous match"}
      hint={formatKeys(action("find.previous").keys)} disabled={!hasResults} onClick={goToPrevious}><ChevronUp /></ToolButton>
    <ToolButton size="icon-xs" side="bottom" label={pdf ? "Next PDF match" : "Next match"}
      hint={formatKeys(action("find.next").keys)} disabled={!hasResults} onClick={goToNext}><ChevronDown /></ToolButton>
  </>;
}

export function FindBarView({ searchInput, replaceInput, searchTerm, setSearchTerm, replaceTerm, setReplaceTerm, showReplace, setShowReplace, caseSensitive, setCaseSensitive, option, search, hasResults, goToPrevious, goToNext, close, handleKeyDown, replace, replaceMatches, className = "absolute top-2 right-4 z-40", readOnly = false }: {
  searchInput: RefObject<HTMLInputElement | null>; replaceInput: RefObject<HTMLInputElement | null>;
  searchTerm: string; setSearchTerm: (value: string) => void;
  replaceTerm: string; setReplaceTerm: (value: string) => void;
  showReplace: boolean; setShowReplace: (update: (value: boolean) => boolean) => void;
  caseSensitive: boolean; setCaseSensitive: (update: (value: boolean) => boolean) => void;
  option: { kind: "regex" | "wholeWords"; pressed: boolean; onToggle: () => void };
  search: { count: number; current: number | null } | null;
  hasResults: boolean; goToPrevious: () => void; goToNext: () => void; close: () => void;
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement>, onEnter: () => void) => void;
  replace: () => void; replaceMatches: (all: boolean) => void;
  className?: string; readOnly?: boolean;
}) {
  // WebKit may clear isComposing before the candidate-confirming keydown.
  const onInputKey = (event: KeyboardEvent<HTMLInputElement>, onEnter: () => void) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    handleKeyDown(event, onEnter);
  };
  return (
    <div role="search" className={`${surfaceClass} ${className} flex w-80 max-w-[calc(100%-2rem)] flex-col gap-1 p-1 pointer-coarse:w-[30rem] pointer-coarse:[&_button]:size-11`}>
      <div className="flex flex-wrap items-center gap-1">
        {!readOnly && <IconTooltip
          label="Toggle replace"
          hint={formatKeys(action("find.replace").keys)}
          side="bottom"
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Toggle replace"
            aria-expanded={showReplace}
            onClick={() => setShowReplace((value) => !value)}
          >
            {showReplace ? <ChevronDown /> : <ChevronRight />}
          </Button>
        </IconTooltip>}
        <input
          ref={searchInput}
          aria-label="Find"
          className={`${findInputClass} min-w-16`}
          placeholder="Find"
          value={searchTerm}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => setSearchTerm(event.target.value)}
          onKeyDown={(event) =>
            onInputKey(event, event.shiftKey ? goToPrevious : goToNext)
          }
        />
        <FindMatchCount query={searchTerm} current={hasResults ? (search?.current ?? 0) + 1 : 0} total={search?.count ?? 0} />
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          <ToggleButton
            label="Match case"
            pressed={caseSensitive}
            onToggle={() => setCaseSensitive((value) => !value)}
          >
            <CaseSensitive />
          </ToggleButton>
          <ToggleButton
            label={option.kind === "wholeWords" ? "Whole words" : "Use regular expression"}
            pressed={option.pressed}
            onToggle={option.onToggle}
          >
            {option.kind === "wholeWords" ? <WholeWord /> : <Regex />}
          </ToggleButton>
          <FindMatchButtons hasResults={hasResults} goToPrevious={goToPrevious} goToNext={goToNext} />
          <IconTooltip label="Close" hint="Esc" side="bottom">
            <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={close}>
              <X />
            </Button>
          </IconTooltip>
        </div>
      </div>
      {!readOnly && showReplace && (
        <div className="flex flex-wrap items-center justify-end gap-1 pl-7 pointer-coarse:pl-12">
          <input
            ref={replaceInput}
            aria-label="Replace with"
            className={`${findInputClass} min-w-16`}
            placeholder="Replace"
            value={replaceTerm}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => setReplaceTerm(event.target.value)}
            onKeyDown={(event) =>
              onInputKey(event, replace)
            }
          />
          <div className="flex items-center gap-1">
            <IconTooltip label="Replace" hint="Enter" side="bottom">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Replace"
                disabled={!hasResults}
                onClick={replace}
              >
                <Replace />
              </Button>
            </IconTooltip>
            <IconTooltip label="Replace all" side="bottom">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Replace all"
                disabled={!hasResults}
                onClick={() => replaceMatches(true)}
              >
                <ReplaceAll />
              </Button>
            </IconTooltip>
          </div>
        </div>
      )}
    </div>
  );
}

function ToggleButton({
  label,
  pressed,
  onToggle,
  children,
}: {
  label: string;
  pressed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (<ToolButton label={label} side="bottom" size="icon-xs" pressed={pressed} onClick={onToggle}>{children}</ToolButton>);
}
