import { useId, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronDown, Plus } from "lucide-react";
import { NEW_MODULE_EVENT, requestApp } from "@/lib/app-events";
import { call } from "@/lib/backend";
import { getStudyOptions } from "@/lib/card-state";
import { dueCountsKey, reviewActivityQuery } from "@/lib/card-sync";
import { startOfDay, subscribeDay } from "@/lib/day-clock";
import { homeActivity, homeModule, offsetDay } from "@/lib/home-activity";
import { modulesQuery, useModules } from "@/lib/modules";
import { queryClient } from "@/lib/query-client";
import {
  addShares, formatInterval, formatRate, formatTime, intervalSummary, parseDay, percent, PERIODS,
  plural, reviewBins, type BinUnit, type PeriodId, type ReviewBin, type Share, type Statistics as Data,
} from "@/lib/statistics";
import { ActivityCalendar } from "./home-charts";
import { useModuleSectionNavigation } from "./module-section-menu";
import { BarChart, Explain } from "./statistics-charts";
import { Button } from "./ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import "./statistics.css";

const ACCENT = "var(--control-accent)";
const STATES = [
  { key: "new", name: "New", color: "var(--stat-new)" },
  { key: "learning", name: "Learning", color: "var(--stat-learning)" },
  { key: "young", name: "Young", color: "var(--stat-young)" },
  { key: "mature", name: "Mature", color: "var(--stat-mature)" },
  { key: "suspended", name: "Suspended", color: "var(--stat-suspended)" },
] as const;
const REVIEWED = STATES.slice(1, 4);
const ANSWERS = [
  { name: "Again", color: "var(--stat-again)" },
  { name: "Hard", color: "var(--stat-hard)" },
  { name: "Good", color: "var(--stat-good)" },
  { name: "Easy", color: "var(--stat-easy)" },
];
const BEHIND = "text-amber-800 dark:text-amber-400";

const shortDate = (date: Date) => date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
const longDate = (date: Date) => date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const monthYear = (date: Date) => date.toLocaleDateString(undefined, { month: "short", year: "numeric" });
const hourName = (hour: number) => new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

// About five labels, counted back from today.
function dateTicks(length: number, label: (index: number) => string) {
  const step = Math.max(1, Math.ceil(length / 5));
  return Array.from({ length: Math.ceil(length / step) }, (_, i) => length - 1 - i * step)
    .map(index => ({ index, label: label(index) }));
}

function Section({ title, about, detail, aside, children }: {
  title: string;
  about?: string;
  detail?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return <section aria-labelledby={id} className="min-w-0 space-y-3">
    <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3">
      <div className="flex items-center gap-1">
        <h2 id={id} className="font-heading text-base font-semibold"><Explain about={about}>{title}</Explain></h2>
        {detail && <span className="ml-1 text-sm text-muted-foreground">{detail}</span>}
      </div>
      {aside}
    </div>
    {children}
  </section>;
}

function Figure({ label, value, sub, about, tone }: { label: string; value: string; sub?: string; about?: string; tone?: string }) {
  return <div className="min-w-0">
    <dt className="flex min-h-5 items-center gap-0.5 text-sm text-muted-foreground">
      <Explain about={about}>{label}</Explain>
    </dt>
    <dd>
      <span className={`block font-heading text-2xl font-semibold ${tone ?? ""}`}>{value}</span>
      {sub && <span className="block text-xs text-muted-foreground">{sub}</span>}
    </dd>
  </div>;
}

// `columns` keeps a row from leaving one figure alone on the next line.
const Figures = ({ children, columns = "@md:grid-cols-4" }: { children: ReactNode; columns?: string }) =>
  <dl className={`grid grid-cols-2 gap-x-4 gap-y-3 ${columns}`}>{children}</dl>;

const Nothing = ({ children }: { children: string }) => <p className="text-sm text-muted-foreground">{children}</p>;

function Legend({ items }: { items: readonly { name: string; color: string }[] }) {
  return <ul className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
    {items.map(item => <li key={item.name} className="flex items-center gap-1.5">
      <i aria-hidden="true" className="size-2.5 rounded-[3px]" style={{ background: item.color }} />{item.name}
    </li>)}
  </ul>;
}

function Today({ data }: { data: Data }) {
  const { today, streak } = data;
  const correct = percent({ passed: today.correct, total: today.reviews });
  const untimed = today.reviews - today.timed;
  return <Section title="Today">
    <Figures columns="@md:grid-cols-3 @2xl:grid-cols-5">
      <Figure label="Reviews" value={today.reviews.toLocaleString()} sub={today.reviews ? `on ${plural(today.cards, "card")}` : "none yet"}
        about="Every answer counts once, so a card answered twice counts twice. Undone reviews don't count." />
      <Figure label="Time" value={today.reviews && !today.timed ? "Unknown" : formatTime(today.timeMs)}
        sub={today.timed ? `${formatTime(today.timeMs / today.timed)} per answer` : undefined}
        about={`From seeing a card to answering it, at most 60 s per answer.${untimed ? ` ${plural(untimed, "answer")} without a recorded time left out.` : ""}`} />
      <Figure label="Correct" value={correct === null ? "No data" : `${correct}%`}
        sub={today.mature ? `mature ${today.matureCorrect} of ${today.mature}` : undefined}
        about="Share of today's answers other than Again. Mature cards are in review with an interval of 21 days or more." />
      <Figure label="Current streak" value={plural(streak.current, "day")}
        about="Days in a row with at least one review. Today doesn't break the streak until it's over." />
      <Figure label="Longest streak" value={plural(streak.longest, "day")} />
    </Figures>
  </Section>;
}

// The year of study days, from the same command as the iOS heatmap. A day
// opens its modules, which narrow the page.
function Calendar({ data, moduleId, names, onSelect }: {
  data: Data;
  moduleId?: string;
  names: Map<string, string>;
  onSelect: (id?: string) => void;
}) {
  const history = useQuery(reviewActivityQuery);
  const today = useMemo(() => parseDay(data.day), [data.day]);
  const activity = useMemo(() => homeActivity((history.data ?? []).filter(row => names.has(row.moduleId)), today, moduleId),
    [history.data, names, today, moduleId]);
  if (history.isError) return <div role="alert">Couldn’t load activity. <Button variant="link" onClick={() => void history.refetch()}>Retry</Button></div>;
  if (!history.isSuccess) return null;
  // The page's period picker covers this too, so the calendar shows the last year without one of its own.
  return <ActivityCalendar key={today.getFullYear()} heading="h2" yearPicker={false} days={activity} today={today} names={names} onSelect={onSelect} />;
}

function FutureDue({ data, range, onRange }: { data: Data; range: number; onRange: (range: number) => void }) {
  const today = parseDay(data.day);
  const days = data.futureDue.days.slice(0, range);
  const total = days.reduce((sum, count) => sum + count, 0);
  const { overdue, dailyLoad } = data.futureDue;
  const name = (index: number) => index === 0 ? "Today" : longDate(offsetDay(today, index));
  const step = range === 30 ? 7 : 15;
  return <Section title="Future due" about="Cards by the day they next fall due, following due dates you set. New cards appear only once you set one. Suspended cards are left out, and so are buried cards due today."
    aside={<div role="group" aria-label="Future due range" className="flex gap-0.5">
      {[30, 90].map(value => <Button key={value} size="xs" variant={range === value ? "pressed" : "ghost"}
        aria-pressed={range === value} onClick={() => onRange(value)}>{value} days</Button>)}
    </div>}>
    <Figures>
      <Figure label="Overdue" value={overdue.toLocaleString()} tone={overdue ? BEHIND : undefined}
        about="Cards due before today and not yet reviewed. They wait on top of today's and are not in the chart." />
      <Figure label={`Next ${range} days`} value={total.toLocaleString()} />
      <Figure label="Per day" value={formatRate(total / range)}
        about={`Cards due in the next ${range} days, today included, divided by ${range}. Overdue cards are left out.`} />
      <Figure label="Daily load" value={formatRate(dailyLoad)}
        about="About how many reviews a day your studied cards will keep asking for: the sum of 1 / interval in days, as in Anki. Suspended cards are left out." />
    </Figures>
    <BarChart key={range} label={`Cards due on each of the next ${range} days`} colors={[ACCENT]} start="first"
      bars={days.map((count, index) => ({ key: String(index), label: `${name(index)}: ${plural(count, "card")} due`, values: [count] }))}
      ticks={Array.from({ length: Math.ceil(range / step) }, (_, i) => i * step)
        .map(index => ({ index, label: index === 0 ? "Today" : shortDate(offsetDay(today, index)) }))}
      summary={total ? `Most on one day: ${Math.max(...days).toLocaleString()}` : `Nothing due in the next ${range} days`} />
  </Section>;
}

function RetentionCell({ share, target }: { share: Share; target: number }) {
  const value = percent(share);
  if (value === null) return <td className="py-2 pl-4 align-top text-xs leading-5 text-muted-foreground">No reviews</td>;
  const below = share.passed / share.total < target;
  return <td className="py-2 pl-4 align-top">
    <div className="flex flex-col @2xl:flex-row @2xl:items-baseline @2xl:justify-between @2xl:gap-x-2">
      <span className={`text-sm font-medium ${below ? BEHIND : ""}`}>{value}%</span>
      <span className="text-xs text-muted-foreground">{share.passed.toLocaleString()} / {share.total.toLocaleString()}</span>
    </div>
    <div aria-hidden="true" className="relative mt-1 h-1 rounded-full bg-muted">
      <div className="h-full rounded-full bg-control-accent" style={{ width: `${value}%` }} />
      <i className="absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${target * 100}%` }} />
    </div>
  </td>;
}

// `shared` means some modules in view set a target of their own.
function TrueRetention({ data, period, target, shared }: { data: Data; period: number; target: number; shared: boolean }) {
  const { days, range } = PERIODS[period];
  const selected = data.periods[period].retention;
  const rows = [
    { name: "Today", retention: data.retentionToday },
    { name: "Last 7 days", retention: data.retentionWeek },
    { name: "Last 30 days", retention: data.periods[0].retention },
    ...(days === 30 ? [] : [{ name: range, retention: selected }]),
  ];
  const overall = addShares(selected.young, selected.mature);
  const value = percent(overall);
  const goal = Math.round(target * 1000) / 10;
  const gap = value === null ? 0 : Math.round((value - goal) * 10) / 10;
  const ever = addShares(data.periods[3].retention.young, data.periods[3].retention.mature).total;
  const about = "Share of answers other than Again on cards in review. Young cards have an interval under 21 days, mature ones 21 days or more. Learning and relearning steps are left out."
    + (shared ? " Some modules set their own target; pick one to compare with it." : "");
  if (!ever) return <Section title="True retention" about={about}>
    <Nothing>Shows once you review cards that have left learning.</Nothing>
  </Section>;
  return <Section title="True retention" detail={`${shared ? "Default target" : "Target"} ${goal}%`} about={about}>
    <p className="flex flex-wrap items-baseline gap-x-3">
      <span className="font-heading text-4xl font-semibold">{value === null ? "No data" : `${value}%`}</span>
      <span className="text-sm text-muted-foreground">
        {value === null ? `No reviews of learnt cards in the ${range.toLowerCase()}.`
          : <>{days === null ? "All time" : range}, <span className={overall.passed / overall.total < target ? BEHIND : ""}>
            {gap === 0 ? "on target" : `${Math.abs(gap)} points ${gap < 0 ? "under" : "over"} target`}
          </span></>}
      </span>
    </p>
    <table className="w-full table-fixed border-collapse tabular-nums">
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th scope="col" className="w-24 @md:w-32"><span className="sr-only">Period</span></th>
          {["Young", "Mature", "All"].map(name => <th key={name} scope="col" className="pl-4 text-left font-normal">{name}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ name, retention }) => <tr key={name}>
          <th scope="row" className="py-2 text-left align-top text-sm font-normal">{name}</th>
          <RetentionCell share={retention.young} target={target} />
          <RetentionCell share={retention.mature} target={target} />
          <RetentionCell share={addShares(retention.young, retention.mature)} target={target} />
        </tr>)}
      </tbody>
    </table>
  </Section>;
}

function binName(bin: ReviewBin, unit: BinUnit, last: boolean) {
  if (unit === "day") return last ? "Today" : longDate(bin.first);
  return unit === "week" ? `Week of ${shortDate(bin.first)}` : monthYear(bin.first);
}

function History({ data, period }: { data: Data; period: number }) {
  const { days, range } = PERIODS[period];
  const { unit, bins, total } = reviewBins(data.days, data.day, days);
  const ticks = dateTicks(bins.length, index => unit === "day"
    ? index === bins.length - 1 ? "Today" : shortDate(bins[index].first)
    : monthYear(bins[index].first));
  const byUnit = unit === "day" ? undefined : `by ${unit}`;
  const untimed = total.reviews - total.timed;
  const inRange = days === null ? "yet" : `in the ${range.toLowerCase()}`;
  const inHours = bins.some(bin => bin.timeMs >= 2 * 3_600_000);
  const timeUnit = inHours ? 3_600_000 : 60_000;
  return <>
    <Section title="Reviews" detail={byUnit} about="Every answer, by the day it was given. Learning includes new and relearning cards."
      aside={<Legend items={REVIEWED} />}>
      {!total.reviews ? <Nothing>{`No reviews ${inRange}.`}</Nothing> : <>
        <Figures>
          <Figure label="Total" value={total.reviews.toLocaleString()} />
          <Figure label="Days studied" value={`${Math.round(total.studied / total.days * 100)}%`}
            sub={`${total.studied.toLocaleString()} of ${plural(total.days, "day")}`} />
          <Figure label="Per day studied" value={formatRate(total.reviews / total.studied)} />
          <Figure label="Per day" value={formatRate(total.reviews / total.days)}
            about="Total divided by every day in the range, studied or not." />
        </Figures>
        <BarChart label={`Reviews ${byUnit ?? "by day"}, ${range.toLowerCase()}`} colors={REVIEWED.map(state => state.color)}
          bars={bins.map((bin, i) => ({ key: bin.key, values: [bin.learning, bin.young, bin.mature],
            label: `${binName(bin, unit, i === bins.length - 1)}: ${plural(bin.learning + bin.young + bin.mature, "review")} (${bin.learning} learning, ${bin.young} young, ${bin.mature} mature)` }))}
          ticks={ticks} summary={`Busiest ${unit}: ${plural(Math.max(...bins.map(bin => bin.learning + bin.young + bin.mature)), "review")}`} />
      </>}
    </Section>
    {total.reviews > 0 && <Section title="Time" detail={byUnit}
      about="From seeing a card to answering it, at most 60 s per answer. Reviews without a recorded time, as in some imports, are left out of every time figure.">
      {!total.timed ? <Nothing>These reviews have no recorded time.</Nothing> : <>
        <Figures>
          <Figure label="Total" value={formatTime(total.timeMs)} />
          <Figure label="Per day studied" value={formatTime(total.timeMs / total.timedDays)}
            about="Total divided by the days that have timed reviews." />
          <Figure label="Per answer" value={formatTime(total.timeMs / total.timed)} />
          {untimed > 0 && <Figure label="Without time" value={untimed.toLocaleString()} sub="answers left out" />}
        </Figures>
        <BarChart label={`Study time ${byUnit ?? "by day"}, ${range.toLowerCase()}`} colors={[ACCENT]} height={88}
          format={value => `${value.toLocaleString()} ${inHours ? "h" : "min"}`}
          bars={bins.map((bin, i) => ({ key: bin.key, values: [bin.timeMs / timeUnit],
            label: `${binName(bin, unit, i === bins.length - 1)}: ${formatTime(bin.timeMs)}` }))}
          ticks={ticks} summary={`Longest ${unit}: ${formatTime(Math.max(...bins.map(bin => bin.timeMs)))}`} />
      </>}
    </Section>}
  </>;
}

function AnswerButtons({ data, period }: { data: Data; period: number }) {
  const { days, range } = PERIODS[period];
  const tallest = Math.max(...data.periods[period].buttons.flatMap(counts =>
    counts.map(count => count / (counts.reduce((sum, each) => sum + each, 0) || 1))));
  return <Section title="Answer buttons" detail={range}
    about="How often each button was pressed, by the card's state when answered. Learning includes new and relearning cards.">
    <div className="grid grid-cols-1 gap-x-8 gap-y-5 @md:grid-cols-3">
      {["Learning", "Young", "Mature"].map((group, g) => {
        const counts = data.periods[period].buttons[g];
        const total = counts.reduce((sum, count) => sum + count, 0);
        return <div key={group} className="space-y-2">
          <h3 className="flex items-baseline justify-between gap-2 text-sm">
            {group}
            <span className="text-xs text-muted-foreground">{total ? `${percent({ passed: total - counts[0], total })}% correct` : `none ${days === null ? "yet" : "in range"}`}</span>
          </h3>
          <ul className="grid grid-cols-4 gap-1 text-center text-[11px] text-muted-foreground tabular-nums">
            {ANSWERS.map((answer, i) => {
              const share = total ? counts[i] / total * 100 : 0;
              return <li key={answer.name} className="min-w-0">
                <span className="sr-only">{`${answer.name}: ${plural(counts[i], "answer")}, ${Math.round(share)}%`}</span>
                <div aria-hidden="true">
                  <div className="flex h-20 flex-col items-center justify-end border-b border-border">
                    {total > 0 && <span className="mb-0.5 text-foreground">{share > 0 && share < 1 ? "<1" : Math.round(share)}%</span>}
                    {share > 0 && <span className="min-h-0.5 w-full max-w-6 rounded-t-[3px]" style={{ height: `${share / 100 / tallest * 76}%`, background: answer.color }} />}
                  </div>
                  <span className="mt-1 block text-foreground">{answer.name}</span>
                  <span className="block">{counts[i].toLocaleString()}</span>
                </div>
              </li>;
            })}
          </ul>
        </div>;
      })}
    </div>
  </Section>;
}

function Hours({ data, period }: { data: Data; period: number }) {
  const { days, range } = PERIODS[period];
  const hours = data.periods[period].hours;
  const most = Math.max(...hours.map(([total]) => total));
  const ticks = [0, 6, 12, 18, 23].map(index => ({ index, label: hourName(index) }));
  const bars = (value: (total: number, correct: number) => number) => hours.map(([total, correct], hour) => ({
    key: String(hour), values: [value(total, correct)],
    label: `${hourName(hour)} to ${hourName((hour + 1) % 24)}: ${plural(total, "review")}${total ? `, ${percent({ passed: correct, total })}% correct` : ""}`,
  }));
  return <Section title="Hour of day" detail={range} about="Answers by the clock time they were given, and the share of them other than Again.">
    {!most ? <Nothing>{`No reviews ${days === null ? "yet" : `in the ${range.toLowerCase()}`}.`}</Nothing> : <>
      <h3 className="text-xs text-muted-foreground">Reviews</h3>
      <BarChart label={`Reviews by hour of day, ${range.toLowerCase()}`} colors={[ACCENT]} height={96} start="first"
        bars={bars(total => total)} ticks={ticks} summary={`Most reviews from ${hourName(hours.findIndex(([total]) => total === most))}`} />
      <h3 className="text-xs text-muted-foreground">Correct</h3>
      <BarChart label={`Share correct by hour of day, ${range.toLowerCase()}`} colors={["var(--stat-good)"]} height={48} max={100} start="first"
        format={value => `${value}%`} bars={bars((total, correct) => total ? correct / total * 100 : 0)} ticks={ticks} summary="" />
    </>}
  </Section>;
}

function CardStates({ data }: { data: Data }) {
  const total = STATES.reduce((sum, state) => sum + data.cards[state.key], 0);
  return <Section title="Card states" detail={plural(total, "card")}
    about="The cards you have now. Reset cards count as new, and suspended ones only as suspended. Learning includes relearning. Young cards are in review with an interval under 21 days, mature ones 21 days or more.">
    <div aria-hidden="true" className="flex h-3 gap-0.5 overflow-hidden rounded-full">
      {STATES.map(state => data.cards[state.key] > 0 &&
        <span key={state.key} className="min-w-1" style={{ flex: `${data.cards[state.key]} 1 0`, background: state.color }} />)}
    </div>
    <dl className={`grid grid-cols-2 gap-x-4 gap-y-3 ${data.cards.suspended ? "@md:grid-cols-3 @2xl:grid-cols-5" : "@md:grid-cols-4"}`}>
      {STATES.filter(state => state.key !== "suspended" || data.cards.suspended > 0).map(state => <div key={state.key}>
        <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <i aria-hidden="true" className="size-2.5 rounded-[3px]" style={{ background: state.color }} />{state.name}
        </dt>
        <dd className="flex items-baseline gap-1.5">
          <span className="font-heading text-2xl font-semibold">{data.cards[state.key].toLocaleString()}</span>
          <span className="text-xs text-muted-foreground">{Math.round(data.cards[state.key] / total * 100)}%</span>
        </dd>
      </div>)}
    </dl>
  </Section>;
}

function Intervals({ data }: { data: Data }) {
  const summary = intervalSummary(data.cards.intervals);
  const name = (from: number, to: number) => from === to ? formatInterval(from) : `${from} to ${to} days`;
  return <Section title="Intervals" about="Days from one review to the next, for cards in review, suspended ones included.">
    <Figures columns="">
      <Figure label="Median" value={formatInterval(summary.median)} />
      <Figure label="Longest" value={formatInterval(summary.longest)} sub={`average ${formatInterval(Math.round(summary.average))}`} />
    </Figures>
    <BarChart label="Cards by interval" colors={[ACCENT]} height={96} start="first"
      bars={summary.bins.map(bin => ({ key: String(bin.from), values: [bin.cards],
        label: `${name(bin.from, bin.to)}: ${plural(bin.cards, "card")}` }))}
      ticks={[0, Math.floor((summary.bins.length - 1) / 2), summary.bins.length - 1]
        .filter((index, i, all) => all.indexOf(index) === i)
        .map(index => ({ index, label: `${summary.bins[index].from}d` }))}
      summary={summary.bins[0].to ? `Each bar is ${summary.bins[0].to + 1} days` : "Each bar is 1 day"} />
  </Section>;
}

function Difficulty({ data }: { data: Data }) {
  const median = data.cards.medianDifficulty!;
  return <Section title="Difficulty" about="How hard FSRS finds each studied card, from 0% (easiest) to 100%. Harder cards grow their intervals more slowly. Suspended cards are included.">
    <Figures>
      <Figure label="Median" value={`${Math.round(median)}%`} sub={plural(data.cards.difficulty.reduce((sum, count) => sum + count, 0), "card")} />
    </Figures>
    <BarChart label="Cards by difficulty" colors={[ACCENT]} height={96} start="first"
      bars={data.cards.difficulty.map((count, i) => ({ key: String(i), values: [count], label: `${i * 10} to ${i * 10 + 10}%: ${plural(count, "card")}` }))}
      ticks={[{ index: 0, label: "Easy" }, { index: 9, label: "Hard" }]} summary="Each bar is 10%" />
  </Section>;
}

function Empty({ line, action }: { line: string; action: ReactNode }) {
  return <div className="flex flex-col items-center gap-3 py-24 text-center">
    <p className="text-sm text-muted-foreground">{line}</p>
    {action}
  </div>;
}

const optionsQuery = queryOptions({ queryKey: [...dueCountsKey, "study-options"], queryFn: getStudyOptions });

function statisticsDay(hour = 0) {
  return startOfDay(Date.now() - hour * 3_600_000);
}

function statisticsQuery(moduleId: string | null, day: number, hour?: number) {
  return queryOptions({
    queryKey: [...dueCountsKey, "statistics", moduleId, day, hour],
    queryFn: () => call<Data>("statistics", { moduleId, now: Date.now(), dayStartHour: hour }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export async function prepareStatistics(scope?: string) {
  await Promise.allSettled([
    queryClient.fetchQuery(reviewActivityQuery),
    Promise.all([queryClient.ensureQueryData(modulesQuery), queryClient.ensureQueryData(optionsQuery)])
      .then(([modules, options]) => {
        const hour = options.global.dayStartHour;
        return queryClient.fetchQuery(statisticsQuery(homeModule(modules, scope) ?? null, statisticsDay(hour), hour));
      }),
  ]);
}

export type StatisticsSearch = { module?: string; period?: PeriodId; due?: 90 };

export function Statistics() {
  const search = useSearch({ from: "/statistics" });
  const navigate = useNavigate();
  const navigateSection = useModuleSectionNavigation();
  const update = (next: Partial<StatisticsSearch>) =>
    void navigate({ to: "/statistics", search: { ...search, ...next }, state: true, replace: true, resetScroll: false });
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setActions(document.getElementById("page-actions-slot"));
  }, []);
  return <StatisticsView search={search} update={update} periodSlot={actions}
    openNotes={moduleId => void navigateSection("notes", moduleId)}
    startReviewing={moduleId => void navigateSection("review", moduleId)}
    newModule={() => requestApp(NEW_MODULE_EVENT)} />;
}

/** The page itself, for a host without the router: the period picker goes in
 * `periodSlot`, or beside `leading` above the page when there is no slot.
 * `nativePeriod` leaves the picker to a native bar. */
export function StatisticsView({ search, update, periodSlot, leading, nativePeriod, openNotes, startReviewing, newModule }: {
  search: StatisticsSearch;
  update: (next: Partial<StatisticsSearch>) => void;
  periodSlot?: HTMLElement | null;
  leading?: ReactNode;
  nativePeriod?: boolean;
  openNotes?: (moduleId?: string) => void;
  startReviewing: (moduleId?: string) => void;
  newModule?: () => void;
}) {
  const { data: modules = [], isSuccess: modulesReady } = useModules();
  const moduleId = homeModule(modules, search.module) ?? null;
  const options = useQuery(optionsQuery);
  const hour = options.data?.global.dayStartHour;
  const day = useSyncExternalStore(subscribeDay, () => statisticsDay(hour));
  const ownTarget = moduleId ? options.data?.overrides[moduleId]?.desiredRetention : undefined;
  const target = ownTarget ?? options.data?.global.desiredRetention ?? 0.9;
  const sharedTarget = !moduleId && modules.some(module => {
    const own = options.data?.overrides[module.id]?.desiredRetention;
    return own !== undefined && own !== target;
  });
  const stats = useQuery({ ...statisticsQuery(moduleId, day, hour), enabled: modulesReady && hour !== undefined });
  const period = Math.max(0, PERIODS.findIndex(item => item.id === search.period));
  const range = search.due === 90 ? 90 : 30;
  const data = stats.data;
  const names = useMemo(() => new Map(modules.map(m => [m.id, m.name || "Untitled module"])), [modules]);

  let body: ReactNode = null;
  if (stats.isError || options.isError) {
    body = <div role="alert">Couldn’t load statistics. <Button variant="link" onClick={() => void (options.isError ? options : stats).refetch()}>Retry</Button></div>;
  } else if (data) {
    const cards = STATES.reduce((sum, state) => sum + data.cards[state.key], 0);
    const scheduled = cards > data.cards.new || data.futureDue.overdue > 0 || data.futureDue.days.some(count => count > 0);
    const reviewed = data.days.length > 0;
    if (!cards && !reviewed) {
      body = <Empty line={moduleId ? "No cards in this module yet." : "No cards yet."} action={modules.length
        ? openNotes && <Button size="sm" onClick={() => openNotes(moduleId ?? undefined)}>Open notes</Button>
        : newModule && <Button size="sm" onClick={newModule}><Plus />New module</Button>} />;
    } else {
      body = <>
        {reviewed ? <Today data={data} /> : <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">No reviews yet. Statistics fill in as you study.</p>
          <Button size="sm" onClick={() => startReviewing(moduleId ?? undefined)}>Start reviewing</Button>
        </div>}
        {reviewed && <Calendar data={data} moduleId={moduleId ?? undefined} names={names} onSelect={module => update({ module })} />}
        {scheduled && <FutureDue data={data} range={range} onRange={due => update({ due: due === 90 ? 90 : undefined })} />}
        {reviewed && <>
          <TrueRetention data={data} period={period} target={target} shared={sharedTarget} />
          <History data={data} period={period} />
          <AnswerButtons data={data} period={period} />
          <Hours data={data} period={period} />
        </>}
        {cards > 0 && <CardStates data={data} />}
        {(data.cards.intervals.length > 0 || data.cards.medianDifficulty !== null) &&
          <div className="grid grid-cols-1 items-start gap-x-8 gap-y-10 @2xl:grid-cols-2">
            {data.cards.intervals.length > 0 && <Intervals data={data} />}
            {data.cards.medianDifficulty !== null && <Difficulty data={data} />}
          </div>}
      </>;
    }
  }

  return <div className="statistics @container mx-auto max-w-(--page-width) space-y-10 px-3 pb-16">
    <h1 className="sr-only">Statistics</h1>
    {(() => {
      const picker = !nativePeriod && data && data.days.length > 0 && 
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" aria-label={`Statistics period: ${PERIODS[period].name}`} />}>
          {PERIODS[period].name}<ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup value={PERIODS[period].id}
            onValueChange={value => update({ period: PERIODS.find(item => item.id === value)?.id })}>
            {PERIODS.map(item => <DropdownMenuRadioItem key={item.id} value={item.id} closeOnClick>{item.name}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>;
      if (periodSlot) return picker && createPortal(picker, periodSlot);
      return (leading || picker) && <div className="flex items-center justify-between gap-2">{leading}{picker}</div>;
    })()}
    {body}
  </div>;
}
