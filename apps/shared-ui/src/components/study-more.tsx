import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowRight, ChevronDown, X } from "lucide-react";
import type { CardFlag } from "@/lib/card-state";
import { extendNewCards, listTags, previewExtraNewCards, studySelectionCount } from "@/lib/card-state";
import { dueCountsKey, flushCardSyncs, useCreatedAtCutoff } from "@/lib/card-sync";
import { reviewHomeState } from "@/lib/review-resume";
import { stageStudy } from "@/lib/card-study-selection";
import { backfillCards } from "@/lib/card-backfill";
import { useModules } from "@/lib/modules";
import { onStudyMoreRequest, studyMoreChoices, studyMoreLabel, type StudyMoreChoice } from "@/lib/study-more";
import { CardFlagIcon, CardFlagOptions, CARD_FLAGS, TagAutocomplete } from "./cards/card-actions";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";

function CountInput({ label, value, max, onChange, suffix }: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
  suffix?: string;
}) {
  // The unit keeps its width when empty, so every number box lines up.
  return <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
    <Input type="number" min={1} max={max} step={1} value={value} aria-label={label}
      className="w-16 appearance-textfield px-2 text-right tabular-nums [&::-webkit-inner-spin-button]:appearance-none"
      onChange={event => onChange(event.currentTarget.value)} />
    <span className="w-7">{suffix}</span>
  </label>;
}

function countInput(value: string, max: number) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= max ? number : 0;
}

function StudyMoreRow({ choice, moduleId, cutoff, ready, busy, start, children }: {
  choice: StudyMoreChoice;
  moduleId?: string;
  cutoff: number | null;
  ready: boolean;
  busy: boolean;
  start: (choice: StudyMoreChoice) => void;
  children?: ReactNode;
}) {
  const enabled = ready && (!!choice.extraNew || !!choice.selection);
  const info = useQuery({
    queryKey: [...dueCountsKey, "study-more", moduleId, cutoff, choice.extraNew, choice.selection],
    enabled,
    queryFn: () => choice.selection ? studySelectionCount(moduleId, choice.selection)
      : previewExtraNewCards(moduleId, choice.extraNew ?? 0, cutoff),
    refetchInterval: 30_000,
  });
  const count = enabled && !info.isError ? info.data ?? 0 : 0;
  const countLabel = `${count.toLocaleString()} ${count === 1 ? "card" : "cards"}`;
  const reason = info.isError ? "Could not count cards" : !enabled || info.isSuccess ? choice.unavailable : "Checking cards…";
  // Tall enough for the reason, so a count that loads moves nothing.
  return <div className="flex min-h-10 items-center justify-between gap-3">
    <div className="min-w-0">
      <h3 className="font-medium">{choice.label}</h3>
      {!count && <p className="text-xs text-muted-foreground">{reason}</p>}
    </div>
    <div className="flex shrink-0 items-center justify-end gap-2">
      {children && <div className="flex w-32 justify-end">{children}</div>}
      <Button size="sm" variant="secondary" className="min-w-24 justify-end tabular-nums"
        aria-label={`${choice.label}, ${countLabel}${count ? "" : `, ${reason}`}`}
        disabled={busy || count === 0 || info.isError} onClick={() => start(choice)}>
        {countLabel}<ArrowRight />
      </Button>
    </div>
  </div>;
}

function StudyMoreDialog({ moduleId, close }: { moduleId?: string; close: () => void }) {
  const { data: modules } = useModules();
  const navigate = useNavigate();
  const router = useRouter();
  const cutoff = useCreatedAtCutoff();
  const [extra, setExtra] = useState("10");
  const [ahead, setAhead] = useState("1");
  const [forgotten, setForgotten] = useState("7");
  const [tag, setTag] = useState("");
  const [flag, setFlag] = useState<CardFlag>(1);
  const [reschedule, setReschedule] = useState(false);
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const indexed = useQuery({
    queryKey: ["study-more-index"],
    queryFn: async () => { await backfillCards(); await flushCardSyncs(); return true; },
    gcTime: 0,
  });
  const { data: tags = [] } = useQuery({
    queryKey: [...dueCountsKey, "study-more-tags", moduleId],
    enabled: !!indexed.data,
    queryFn: () => listTags(moduleId),
  });

  const start = async (choice: StudyMoreChoice) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      let selection = choice.selection;
      if (choice.extraNew) {
        const cardIds = await extendNewCards(moduleId ?? null, choice.extraNew, Date.now(), { createdAtCutoff: cutoff });
        if (!cardIds.length) { setError("No additional new cards are available now."); return; }
        selection = { cardIds };
      }
      if (!selection) return;
      const title = choice === choices.tag ? `Tag: ${tag}`
        : choice === choices.flag ? (flag ? `${CARD_FLAGS[flag].name} flag` : "Unflagged cards") : choice.label;
      const cardStudy = stageStudy({ moduleId, selection, reschedule: choice.reschedule }, title);
      await navigate({ to: "/review", search: { module: moduleId, cardStudy }, state: { reviewHome: reviewHomeState(router.state.location) } });
      close();
    } catch (error) {
      setError(String(error));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const choices = studyMoreChoices(countInput(extra, 9999), countInput(ahead, 365), countInput(forgotten, 365), tag, flag, reschedule);
  const row = { moduleId, cutoff, ready: !!indexed.data, busy, start: (choice: StudyMoreChoice) => { void start(choice); } };
  return <Dialog open onOpenChange={open => { if (!open && !working.current) close(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{studyMoreLabel}</DialogTitle>
        <DialogDescription>{moduleId ? modules?.find(module => module.id === moduleId)?.name || "Untitled module" : "All modules"}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <StudyMoreRow {...row} choice={choices.new}>
          <CountInput label="Extra new cards" value={extra} max={9999} onChange={setExtra} />
        </StudyMoreRow>
        <div className="grid gap-1">
          <StudyMoreRow {...row} choice={choices.ahead}>
            <CountInput label="Days to review ahead" value={ahead} max={365} onChange={setAhead} suffix="days" />
          </StudyMoreRow>
          <label className="flex w-fit items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" className="accent-primary" checked={reschedule} onChange={event => setReschedule(event.target.checked)} />
            Reschedule reviews studied ahead
          </label>
        </div>
        <StudyMoreRow {...row} choice={choices.forgotten}>
          <CountInput label="Days to look back for forgotten cards" value={forgotten} max={365} onChange={setForgotten} suffix="days" />
        </StudyMoreRow>
        <StudyMoreRow {...row} choice={choices.tag}>
          <div className="flex w-full justify-end">
            {tag ? <Button className="max-w-full" variant="ghost" size="sm" onClick={() => setTag("")} aria-label={`Change tag, currently ${tag}`}>
              <span className="truncate">{tag}</span><X />
            </Button> : <TagAutocomplete label="Choose a tag" tags={tags} onSelect={setTag} includeParents />}
          </div>
        </StudyMoreRow>
        <StudyMoreRow {...row} choice={choices.flag}>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="secondary" size="sm" aria-label={`Flag: ${CARD_FLAGS[flag].name}`} />}>
              <CardFlagIcon flag={flag} />{CARD_FLAGS[flag].name}<ChevronDown />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end"><CardFlagOptions value={flag} onSelect={setFlag} /></DropdownMenuContent>
          </DropdownMenu>
        </StudyMoreRow>
        <StudyMoreRow {...row} choice={choices.random} />
      </div>
      <p className="text-xs text-muted-foreground">Practice doesn’t change your schedule. Extra new cards and reviews you choose to reschedule count toward your study history.</p>
      {(error || indexed.isError) && <p role="alert" className="text-sm text-destructive">{error || String(indexed.error)}</p>}
    </DialogContent>
  </Dialog>;
}

export function StudyMore() {
  const [request, setRequest] = useState<{ moduleId?: string }>();
  useEffect(() => onStudyMoreRequest(setRequest), []);
  return request && <StudyMoreDialog key={request.moduleId ?? ""} moduleId={request.moduleId} close={() => setRequest(undefined)} />;
}
