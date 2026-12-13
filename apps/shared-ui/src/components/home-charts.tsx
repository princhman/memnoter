import { useMemo, useState } from "react";
import { dateKey, offsetDay, type Activity, type homeActivity } from "@/lib/home-activity";
import { Button } from "./ui/button";

type Scope = { names: Map<string, string>; onSelect: (id?: string) => void };
type Summary = ReturnType<typeof homeActivity>;
const modes = ["All", "Reviews", "Writing"] as const;
const tint = (percent: number) => `color-mix(in srgb, var(--control-accent) ${percent}%, var(--background))`;
const monthName = (date: Date) => date.toLocaleDateString(undefined, { month: "short" });

function totals(rows: Activity[]) {
  return rows.reduce((sum, row) => ({
    words: sum.words + row.words, reviews: sum.reviews + row.reviews,
  }), { words: 0, reviews: 0 });
}

function describe({ words, reviews }: ReturnType<typeof totals>, mode: typeof modes[number]) {
  return [
    mode !== "Writing" && reviews.toLocaleString() + (reviews === 1 ? " review" : " reviews"),
    mode !== "Reviews" && words.toLocaleString() + (words === 1 ? " word" : " words"),
  ].filter(Boolean).join(", ");
}

export function ActivityCalendar({ days, today, names, onSelect }: Scope & { days: Summary["days"]; today: Date }) {
  const [mode, setMode] = useState<typeof modes[number]>("All");
  const [picked, setPicked] = useState<string>();
  const [hover, setHover] = useState<string>();
  const start = useMemo(() => offsetDay(today, -364), [today]);
  const pad = (start.getDay() + 6) % 7;
  const dates = useMemo(() => Array.from({ length: 365 }, (_, index) => {
    const date = offsetDay(start, index);
    const key = dateKey(date);
    const rows = days.get(key) ?? [];
    const { words, reviews } = totals(rows);
    const level = Math.max(mode === "Reviews" ? 0 : words / 500, mode === "Writing" ? 0 : reviews / 40);
    const label = index === 364 ? "Today" : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return { date, key, rows, level, label: label + ", " + describe({ words, reviews }, mode) };
  }), [days, mode, start]);
  const current = dates.find(d => d.key === (hover ?? picked)) ?? dates[364];
  const active = dates.filter(d => d.level > 0).length;
  const colors = ["var(--muted)", tint(28), tint(50), tint(73), tint(100)];
  return <section aria-label="Activity" className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 className="font-heading text-xl font-semibold">{active} active {active === 1 ? "day" : "days"}</h1>
        <p className="text-sm text-muted-foreground">{describe(totals([...days.values()].flat()), mode)} in the last year</p>
      </div>
      <div className="flex gap-1">{modes.map(m => <Button key={m} size="sm" variant={mode === m ? "pressed" : "ghost"}
        aria-pressed={mode === m} onClick={() => setMode(m)}>{m}</Button>)}</div>
    </div>
    <div className="overflow-x-auto py-1 px-0.5">
      <div className="grid min-w-[540px] gap-[3px] text-[11px] text-muted-foreground"
        style={{ gridTemplateColumns: "30px repeat(53,minmax(0,1fr))" }}>
        {dates.map(({ date, key }, i) => date.getDate() === 1 && i < 355 &&
          <span key={key} style={{ gridRow: 1, gridColumn: 2 + Math.floor((i + pad) / 7) }}>{monthName(date)}</span>)}
        {["Mon", "Wed", "Fri"].map((name, i) => <span key={name} className="relative" style={{ gridColumn: 1, gridRow: 2 + i * 2 }}>
          <span className="absolute top-1/2 -translate-y-1/2">{name}</span>
        </span>)}
        {dates.map(({ key, label, level }, i) => <button key={key} aria-label={label} aria-pressed={picked === key}
          className="aspect-square w-full cursor-pointer rounded-[3px] hover:outline-1 aria-pressed:outline-2 outline-foreground"
          style={{ gridColumn: 2 + Math.floor((i + pad) / 7), gridRow: 2 + (i + pad) % 7,
            background: colors[Math.min(4, Math.ceil(level * 4))] }}
          tabIndex={key === (picked ?? dates[364].key) ? 0 : -1}
          onKeyDown={event => {
            const step = new Map([["ArrowLeft", -7], ["ArrowRight", 7], ["ArrowUp", -1], ["ArrowDown", 1]]).get(event.key);
            if (!step) return;
            event.preventDefault();
            event.currentTarget.parentElement?.querySelectorAll("button")[i + step]?.focus();
          }}
          onMouseEnter={() => setHover(key)} onMouseLeave={() => setHover(undefined)}
          onFocus={() => setHover(key)} onBlur={() => setHover(undefined)}
          onClick={() => setPicked(picked === key ? undefined : key)} />)}
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>{current.label}</span>
      <span className="flex items-center gap-1">Less {colors.map(color => <i key={color} className="size-3 rounded-[3px]" style={{ background: color }} />)} More</span>
    </div>
    {mode === "Writing" && <p className="text-xs text-muted-foreground">Writing history starts on this device with your first tracked edit.</p>}
    {picked && <div className="flex flex-wrap gap-1">
      {[...new Set(days.get(picked)?.map(row => row.moduleId))].map(id =>
        <Button key={id} size="sm" variant="ghost" onClick={() => onSelect(id)}>
          {names.get(id)} <span className="text-muted-foreground">{describe(totals(days.get(picked)!.filter(row => row.moduleId === id)), mode)}</span>
        </Button>)}
    </div>}
  </section>;
}

function duration(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (ms > 0 && !minutes) return "<1 min";
  return minutes >= 60 ? (minutes / 60).toFixed(1) + " h" : minutes + " min";
}

export function StudyCharts({ activity, names, selected, onSelect, month, onMonth }: Scope & {
  activity: Summary; selected?: string; month: number; onMonth: (month: number) => void;
}) {
  const { months, subjects } = activity;
  const maxTime = Math.max(1, ...months.map(m => [...m.time.values()].reduce((a, b) => a + b, 0)));
  const maxCards = Math.max(1, ...months.map(m => m.studied));
  const current = months[month];
  const colors = [tint(100), tint(60), "var(--muted-foreground)", tint(35)];
  const cell = "flex h-36 min-w-0 flex-1 cursor-pointer flex-col items-center justify-end gap-2 rounded-md pb-1 text-xs text-muted-foreground hover:bg-accent aria-pressed:text-link aria-pressed:font-semibold";
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-10">
    <section>
      <h2 className="font-heading font-semibold">What you studied</h2>
      <p className="mb-3 text-sm text-muted-foreground">Estimated writing and review time</p>
      <div className="flex">{months.map((m, i) => {
        const total = [...m.time.values()].reduce((a, b) => a + b, 0);
        return <button key={m.key} className={cell} onClick={() => onMonth(i)} aria-pressed={month === i}
          title={duration(total)} aria-label={monthName(m.date) + ", " + duration(total)}>
          <span className="flex w-3/5 flex-col-reverse overflow-hidden rounded-xs" style={{ height: 105 * total / maxTime }}>
            {subjects.map(([id], j) => <span key={id} style={{ height: 105 * (m.time.get(id) ?? 0) / maxTime, background: colors[j] ?? "var(--muted)" }} />)}
          </span>{monthName(m.date)}
        </button>;
      })}</div>
      <div className="mt-3 max-h-36 space-y-1 overflow-y-auto text-sm">
        {subjects.map(([id], i) => <button key={id} onClick={() => onSelect(selected === id ? undefined : id)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent" aria-pressed={id === selected}>
          <i className="size-2.5 shrink-0 rounded-xs" style={{ background: colors[i] ?? "var(--muted)" }} />
          <span className="truncate">{names.get(id)}</span>
          <span className="ml-auto shrink-0">{duration(current.time.get(id) ?? 0)}</span>
        </button>)}
        {!subjects.length && <p className="text-sm text-muted-foreground">Write notes or review cards to see your study time.</p>}
      </div>
    </section>
    <section>
      <h2 className="font-heading font-semibold">Memory growth</h2>
      <p className="mb-3 text-sm text-muted-foreground">Cards by scheduled review interval</p>
      <div className="relative flex">
        <svg viewBox="0 0 300 110" preserveAspectRatio="none" className="pointer-events-none absolute top-0 h-[115px] w-full" aria-hidden="true">
          {(["studied", "long"] as const).map((key, j) => {
            const points = months.map((m, i) => [25 + 50 * i, 106 - 100 * m[key] / maxCards]);
            const line = points.map(p => p.join(",")).join(" ");
            return <g key={key} fill={colors[1 - j]}>
              <polygon points={"25,106 " + line + " 275,106"} opacity=".12" />
              <polyline points={line} fill="none" stroke={colors[1 - j]} strokeWidth="2.5" />
              <circle cx={points[month][0]} cy={points[month][1]} r="3.5" />
            </g>;
          })}
        </svg>
        {months.map((m, i) => <button key={m.key} className={cell} aria-pressed={month === i}
          aria-label={monthName(m.date) + ", " + m.studied + " studied, " + m.long + " at 30 days or more"}
          onClick={() => onMonth(i)}>{monthName(m.date)}</button>)}
      </div>
      <div className="mt-3 space-y-1 text-sm">{["All studied cards", "Interval of 30+ days"].map((name, i) =>
        <div key={name} className="flex items-center gap-2 px-1.5 py-1">
          <i className="size-2.5 rounded-xs" style={{ background: colors[1 - i] }} />
          {name}<span className="ml-auto">{i ? current.long : current.studied}</span>
        </div>)}</div>
    </section>
  </div>;
}
