import { useMemo, useState, type ReactNode } from "react";
import { dateKey, offsetDay, shadeScale, type Activity, type homeActivity } from "@/lib/home-activity";
import { Button } from "./ui/button";

type Summary = ReturnType<typeof homeActivity>;
const tint = (percent: number) => `color-mix(in srgb, var(--control-accent) ${percent}%, var(--background))`;
const monthName = (date: Date) => date.toLocaleDateString(undefined, { month: "short" });

function reviewCount(rows: Activity[]) {
  return rows.reduce((sum, row) => sum + row.reviews, 0);
}

function describe(rows: Activity[]) {
  const reviews = reviewCount(rows);
  return reviews.toLocaleString() + (reviews === 1 ? " review" : " reviews");
}

export function ActivityCalendar({ days, today, names, onSelect, action, yearPicker = true, heading: Heading = "h1" }: { days: Summary; today: Date; names: Map<string, string>; onSelect?: (id?: string) => void; action?: ReactNode; yearPicker?: boolean; heading?: "h1" | "h2" }) {
  const thisYear = today.getFullYear();
  const [year, setYear] = useState(action || !yearPicker ? 0 : thisYear);
  const first = Math.min(year || thisYear, ...Array.from(days.keys(), key => Number(key.slice(0, 4))));
  const [picked, setPicked] = useState<string>();
  const [hover, setHover] = useState<string>();
  const start = useMemo(() => year ? new Date(year, 0, 1) : offsetDay(today, -364), [today, year]);
  const pad = (start.getDay() + 6) % 7;
  const length = year && new Date(year, 1, 29).getMonth() === 1 ? 366 : 365;
  const dates = useMemo(() => Array.from({ length }, (_, index) => {
    const date = offsetDay(start, index);
    const key = dateKey(date);
    const rows = days.get(key) ?? [];
    const count = reviewCount(rows);
    const label = key === dateKey(today) ? "Today" : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return { date, key, future: date > today, count, label: label + ", " + describe(rows) };
  }), [days, start, today, length]);
  const last = dates.find(d => d.key === dateKey(today)) ?? dates[length - 1];
  const current = dates.find(d => d.key === (hover ?? picked)) ?? last;
  const active = dates.filter(d => d.count > 0).length;
  const shade = shadeScale(dates.map(d => d.count));
  const colors = ["var(--muted)", tint(28), tint(50), tint(73), tint(100)];
  return <section aria-label="Activity" className="space-y-3">
    <div className="flex items-center justify-between">
      {action ? <><h2 className="text-base font-semibold">Activity</h2>{action}</> : <>
      <div>
        <Heading className={`font-heading font-semibold ${Heading === "h1" ? "text-xl" : "text-base"}`}>{active} active {active === 1 ? "day" : "days"}</Heading>
        <p className="text-sm text-muted-foreground">{describe(dates.flatMap(d => days.get(d.key) ?? []))} {year ? "in " + year : "in the last year"}</p>
      </div>
      {yearPicker && <select aria-label="Activity period" className="cursor-pointer rounded-md bg-background px-2 py-1 text-sm hover:bg-accent"
        value={year} onChange={event => { setYear(Number(event.target.value)); setPicked(undefined); setHover(undefined); }}>
        <option value={0}>Last 365 days</option>
        {Array.from({ length: thisYear - first + 1 }, (_, i) => <option key={i}>{thisYear - i}</option>)}
      </select>}
      </>}
    </div>
    <div className="overflow-x-auto py-1 px-0.5">
      <div className={`grid gap-[3px] text-[11px] text-muted-foreground ${action ? "min-w-[460px]" : "min-w-[540px]"}`}
        style={{ gridTemplateColumns: `30px repeat(${Math.ceil((length + pad) / 7)},minmax(0,1fr))` }}>
        {dates.map(({ date, key }, i) => date.getDate() === 1 && i < 355 &&
          <span key={key} style={{ gridRow: 1, gridColumn: 2 + Math.floor((i + pad) / 7) }}>{monthName(date)}</span>)}
        {["Mon", "Wed", "Fri"].map((name, i) => <span key={name} className="relative" style={{ gridColumn: 1, gridRow: 2 + i * 2 }}>
          <span className="absolute top-1/2 -translate-y-1/2">{name}</span>
        </span>)}
        {action ? dates.map(({ key, count, future }, i) => <span key={key}
          className="aspect-square w-full rounded-[3px]"
          style={{ gridColumn: 2 + Math.floor((i + pad) / 7), gridRow: 2 + (i + pad) % 7,
            background: future ? undefined : colors[shade(count)] }}
          onMouseEnter={() => setHover(key)} onMouseLeave={() => setHover(undefined)} />)
          : dates.map(({ key, label, count, future }, i) => <button disabled={future} key={key} aria-label={label} aria-pressed={picked === key}
          className="disabled:invisible aspect-square w-full cursor-pointer rounded-[3px] hover:outline-1 aria-pressed:outline-2 outline-foreground"
          style={{ gridColumn: 2 + Math.floor((i + pad) / 7), gridRow: 2 + (i + pad) % 7,
            background: colors[shade(count)] }}
          tabIndex={key === (picked ?? last.key) ? 0 : -1}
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
    {picked && onSelect && <div className="flex flex-wrap gap-1">
      {[...new Set(days.get(picked)?.map(row => row.moduleId))].map(id =>
        <Button key={id} size="sm" variant="ghost" onClick={() => onSelect(id)}>
          {names.get(id)} <span className="text-muted-foreground">{describe(days.get(picked)!.filter(row => row.moduleId === id))}</span>
        </Button>)}
    </div>}
  </section>;
}
