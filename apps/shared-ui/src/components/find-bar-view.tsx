import { ToolButton } from "./ui/tool-button";
import { surfaceClass } from "./ui/surface";
import { action, formatKeys } from "@/lib/shortcuts";
import type { KeyboardEvent, RefObject, ReactNode } from "react";
import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, Regex, Replace, ReplaceAll, X, WholeWord } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/icon-tooltip";
const inputClassName = "h-7 min-w-0 flex-1 rounded-md bg-muted px-2 text-sm outline-none placeholder:text-muted-foreground dark:bg-muted";
export function FindBarView({ searchInput, replaceInput, searchTerm, setSearchTerm, replaceTerm, setReplaceTerm, showReplace, setShowReplace, caseSensitive, setCaseSensitive, option, search, hasResults, goToPrevious, goToNext, close, handleKeyDown, replace, replaceMatches, className = "absolute top-10 right-4 z-40", readOnly = false }: {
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
  return (
    <div className={`${surfaceClass} ${className} flex w-80 flex-col gap-1 p-1`}>
      <div className="flex items-center gap-1">
        <IconTooltip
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
        </IconTooltip>
        <input
          ref={searchInput}
          aria-label="Find"
          className={inputClassName}
          placeholder="Find"
          value={searchTerm}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => setSearchTerm(event.target.value)}
          onKeyDown={(event) =>
            handleKeyDown(event, event.shiftKey ? goToPrevious : goToNext)
          }
        />
        <span
          aria-hidden="true"
          className="w-12 shrink-0 text-center text-xs text-muted-foreground tabular-nums"
        >
          {searchTerm
            ? hasResults
              ? `${(search?.current ?? 0) + 1}/${search?.count}`
              : "0/0"
            : ""}
        </span>
        {/* The count read out as it changes, in words rather than "3/10". */}
        <span aria-live="polite" aria-atomic="true" className="sr-only">
          {searchTerm
            ? hasResults
              ? `Match ${(search?.current ?? 0) + 1} of ${search?.count}`
              : "No matches"
            : ""}
        </span>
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
        <IconTooltip
          label="Previous match"
          hint={formatKeys(action("find.previous").keys)}
          side="bottom"
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Previous match"
            disabled={!hasResults}
            onClick={goToPrevious}
          >
            <ChevronUp />
          </Button>
        </IconTooltip>
        <IconTooltip label="Next match" hint={formatKeys(action("find.next").keys)} side="bottom">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Next match"
            disabled={!hasResults}
            onClick={goToNext}
          >
            <ChevronDown />
          </Button>
        </IconTooltip>
        <IconTooltip label="Close" hint="Esc" side="bottom">
          <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={close}>
            <X />
          </Button>
        </IconTooltip>
      </div>
      {showReplace && (
        <div className="flex items-center gap-1 pl-7">
          <input
            ref={replaceInput}
            aria-label="Replace with"
            className={inputClassName}
            placeholder="Replace"
            value={replaceTerm}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => setReplaceTerm(event.target.value)}
            onKeyDown={(event) =>
              handleKeyDown(event, replace)
            }
          />
          <IconTooltip label="Replace" hint="Enter" side="bottom">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Replace"
              disabled={!hasResults || readOnly}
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
              disabled={!hasResults || readOnly}
              onClick={() => replaceMatches(true)}
            >
              <ReplaceAll />
            </Button>
          </IconTooltip>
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
