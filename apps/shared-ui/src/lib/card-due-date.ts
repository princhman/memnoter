import type { StudyDay } from "./card-state";

export type CardDueDate = { from: number; to: number } | { date: string };

export function parseCardDueDate(text: string): CardDueDate | undefined {
  const input = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const date = new Date(input);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input && Number(input.slice(0, 4)) >= 1970) {
      return { date: input };
    }
    return;
  }
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(input);
  if (!match) return;
  const from = Number(match[1]);
  const to = Number(match[2] ?? match[1]);
  if (to < from || to > 36500) return;
  return { from, to };
}

export function cardDueTimes(value: CardDueDate, day: StudyDay): number[] {
  const [year, month, date] = ("date" in value ? value.date : day.label).split("-").map(Number);
  const from = "date" in value ? 0 : value.from;
  const to = "date" in value ? 0 : value.to;
  return Array.from({ length: to - from + 1 }, (_, index) => {
    const offset = from + index;
    return offset === 0 && !("date" in value) ? day.start : new Date(year, month - 1, date + offset, day.hour).getTime();
  });
}
