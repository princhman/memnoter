// The shapes of the core's `statistics` command (statistics.rs defines every
// number) and the arithmetic that only concerns how they are drawn.
import { dateKey, offsetDay } from "./home-activity.ts";

export const DESIRED_RETENTION = 0.9;
export const DAY_START_HOUR = 0;

export type Share = { passed: number; total: number };
export type Retention = { young: Share; mature: Share };
export type StudyDay = { day: string; learning: number; young: number; mature: number; timeMs: number; timed: number };

export type Statistics = {
  day: string;
  today: { reviews: number; cards: number; timeMs: number; timed: number; correct: number; mature: number; matureCorrect: number };
  streak: { current: number; longest: number };
  days: StudyDay[];
  retentionToday: Retention;
  retentionWeek: Retention;
  periods: { retention: Retention; buttons: number[][]; hours: [number, number][] }[];
  futureDue: { overdue: number; days: number[]; dailyLoad: number };
  cards: {
    new: number;
    learning: number;
    young: number;
    mature: number;
    intervals: [number, number][];
    difficulty: number[];
    medianDifficulty: number | null;
  };
};

// In the order of the core's `periods`.
export const PERIODS = [
  { id: "1m", name: "1 month", range: "Last 30 days", days: 30 },
  { id: "3m", name: "3 months", range: "Last 90 days", days: 90 },
  { id: "1y", name: "1 year", range: "Last 365 days", days: 365 },
  { id: "all", name: "All time", range: "All time", days: null },
] as const;

export type PeriodId = typeof PERIODS[number]["id"];

export function parseDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}

export type BinUnit = "day" | "week" | "month";
export type ReviewBin = Omit<StudyDay, "day"> & { key: string; first: Date; days: number };

const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 86_400_000);

// The period's days as bars: daily up to 90 days, then weeks starting Monday,
// then calendar months. Days without reviews keep their place.
export function reviewBins(days: StudyDay[], today: string, period: number | null) {
  const end = parseDay(today);
  const history = days.length ? daysBetween(parseDay(days[0].day), end) + 1 : 1;
  // A new history still gets a month of room.
  const length = period ?? Math.max(30, history);
  const unit: BinUnit = length <= 90 ? "day" : length <= 730 ? "week" : "month";
  const byDay = new Map(days.map(day => [day.day, day]));
  const bins: ReviewBin[] = [];
  const total = { reviews: 0, studied: 0, timeMs: 0, timed: 0, timedDays: 0, days: period ?? history };
  for (let offset = 1 - length; offset <= 0; offset++) {
    const date = offsetDay(end, offset);
    const first = unit === "day" ? date
      : unit === "week" ? offsetDay(date, -((date.getDay() + 6) % 7))
      : new Date(date.getFullYear(), date.getMonth(), 1);
    const key = dateKey(first);
    let bin = bins[bins.length - 1];
    if (bin?.key !== key) {
      bin = { key, first, days: 0, learning: 0, young: 0, mature: 0, timeMs: 0, timed: 0 };
      bins.push(bin);
    }
    bin.days++;
    const day = byDay.get(dateKey(date));
    if (!day) continue;
    bin.learning += day.learning;
    bin.young += day.young;
    bin.mature += day.mature;
    bin.timeMs += day.timeMs;
    bin.timed += day.timed;
    total.reviews += day.learning + day.young + day.mature;
    total.studied++;
    total.timeMs += day.timeMs;
    total.timed += day.timed;
    if (day.timed) total.timedDays++;
  }
  return { unit, bins, total };
}

const INTERVAL_WIDTHS = [1, 7, 14, 30, 90, 180, 365, 730];

export function intervalSummary(intervals: [number, number][]) {
  const count = intervals.reduce((sum, [, cards]) => sum + cards, 0);
  // The interval of the card at a position in the sorted list of cards.
  const at = (position: number) => {
    let seen = 0;
    return intervals.find(([, cards]) => (seen += cards) > position)?.[0] ?? 0;
  };
  const longest = intervals[intervals.length - 1]?.[0] ?? 0;
  const width = INTERVAL_WIDTHS.find(width => Math.floor(longest / width) < 30) ?? Math.ceil((longest + 1) / 30);
  const bins = Array.from({ length: Math.floor(longest / width) + 1 }, (_, index) =>
    ({ from: index * width, to: (index + 1) * width - 1, cards: 0 }));
  for (const [days, cards] of intervals) bins[Math.floor(days / width)].cards += cards;
  return {
    count,
    median: count ? (at(Math.floor((count - 1) / 2)) + at(Math.floor(count / 2))) / 2 : 0,
    average: count ? intervals.reduce((sum, [days, cards]) => sum + days * cards, 0) / count : 0,
    longest,
    bins,
  };
}

export function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

const oneDecimal = (value: number) => (Math.round(value * 10) / 10).toLocaleString();

/** An average, with a decimal only while it is small. */
export function formatRate(value: number) {
  return value < 10 ? oneDecimal(value) : Math.round(value).toLocaleString();
}

export function formatTime(ms: number) {
  if (ms <= 0) return "0 min";
  if (ms < 60_000) return `${oneDecimal(ms / 1000)} s`;
  const minutes = ms / 60_000;
  if (minutes < 10) return `${oneDecimal(minutes)} min`;
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  return whole % 60 ? `${Math.floor(whole / 60).toLocaleString()} h ${whole % 60} min` : `${(whole / 60).toLocaleString()} h`;
}

export function formatInterval(days: number) {
  if (days < 1) return "under 1 day";
  if (days < 30.5) return days === 1 ? "1 day" : `${oneDecimal(days)} days`;
  if (days < 365) return `${oneDecimal(days / 30.4)} months`;
  return days < 383 ? "1 year" : `${oneDecimal(days / 365)} years`;
}

/** A share as a percentage with at most one decimal, or null with nothing to share. */
export function percent({ passed, total }: Share) {
  return total ? Math.round(passed / total * 1000) / 10 : null;
}

export function addShares(a: Share, b: Share): Share {
  return { passed: a.passed + b.passed, total: a.total + b.total };
}
