import { useRef, useState } from "react";
import { IconTooltip } from "./ui/icon-tooltip";

// A label that explains itself on hover or focus, marked by a dotted underline
// rather than an icon beside it.
export function Explain({ about, children }: { about?: string; children: string }) {
  if (!about) return children;
  return <IconTooltip label={about}>
    <button type="button" aria-description={about}
      className="cursor-help rounded-sm text-left underline decoration-current/35 decoration-dotted underline-offset-4 outline-none hover:decoration-current/70 focus-visible:ring-2 focus-visible:ring-ring">
      {children}
    </button>
  </IconTooltip>;
}

export type Bar = { key: string; label: string; values: number[] };

// The next round number above whose middle gridline is whole too.
function ceiling(value: number) {
  if (value <= 2) return 2;
  if (value <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(value));
  return [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10, 12].map(factor => Math.round(factor * step))
    .find(top => top >= value && top % 2 === 0)!;
}

// Columns on one scale. Like the Home calendar, the bar under the pointer or
// keyboard focus is named in a line below, and arrows move between bars.
export function BarChart({ label, bars, colors, ticks, summary, height = 128, max, format = String, start = "last" }: {
  label: string;
  bars: Bar[];
  colors: string[];
  ticks: { index: number; label: string }[];
  summary: string;
  height?: number;
  max?: number;
  format?: (value: number) => string;
  /** The bar Tab lands on. */
  start?: "first" | "last";
}) {
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const [tab, setTab] = useState<number>();
  const plot = useRef<HTMLDivElement>(null);
  const top = max ?? ceiling(Math.max(0, ...bars.map(bar => bar.values.reduce((sum, value) => sum + value, 0))));
  const tabbed = Math.min(tab ?? (start === "first" ? 0 : bars.length - 1), bars.length - 1);
  const active = bars[hover ?? focus ?? -1];
  return <div className="space-y-1">
    <div className="flex gap-2 text-[11px] text-muted-foreground">
      <div aria-hidden="true" className="relative w-9 shrink-0 whitespace-nowrap tabular-nums" style={{ height }}>
        {[top, top / 2, 0].map((value, i) => <span key={i} className="absolute right-0 -translate-y-1/2" style={{ top: `${i * 50}%` }}>{format(value)}</span>)}
      </div>
      <div className="relative min-w-0 flex-1" style={{ height }}>
        {[0, 50, 100].map(at => <i key={at} aria-hidden="true" className="absolute inset-x-0 h-px bg-border" style={{ top: `${at}%` }} />)}
        <div ref={plot} role="group" aria-label={label} className="relative flex h-full">
          {bars.map((bar, i) => <button type="button" key={bar.key} aria-label={bar.label} tabIndex={i === tabbed ? 0 : -1}
            className="flex h-full min-w-0 flex-1 cursor-default flex-col-reverse items-center gap-px px-px outline-none hover:bg-foreground/5 focus-visible:bg-foreground/10"
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(undefined)}
            onFocus={() => { setFocus(i); setTab(i); }} onBlur={() => setFocus(undefined)}
            onKeyDown={event => {
              const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: bars.length - 1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              plot.current?.querySelectorAll("button")[next]?.focus();
            }}>
            {bar.values.map((value, part) => value > 0 && <span key={part} className="min-h-0.5 w-full max-w-5 last:rounded-t-[3px]"
              style={{ height: `${value / top * 100}%`, background: colors[part] }} />)}
          </button>)}
        </div>
      </div>
    </div>
    <div aria-hidden="true" className="relative ml-11 h-4 text-[11px] whitespace-nowrap text-muted-foreground">
      {ticks.map(tick => {
        const at = (tick.index + 0.5) / bars.length * 100;
        // Labels near an edge stay inside the chart.
        const shift = at < 6 ? "0" : at > 94 ? "-100%" : "-50%";
        return <span key={tick.index} className="absolute top-0" style={{ left: `${at < 6 ? 0 : at > 94 ? 100 : at}%`, transform: `translateX(${shift})` }}>{tick.label}</span>;
      })}
    </div>
    <p aria-live="polite" className="ml-11 min-h-4 text-xs text-muted-foreground">{active?.label ?? summary}</p>
  </div>;
}
