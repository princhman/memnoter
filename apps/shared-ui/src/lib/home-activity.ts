export type Activity = {
  moduleId: string;
  day: string;
  reviews: number;
  words: number;
  activeMs: number;
  studiedDelta: number;
  longDelta: number;
  sectionId: string | null;
};

export function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function offsetDay(today: Date, days: number) {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
}

export function homeActivity(rows: Activity[], today: Date, moduleId?: string) {
  const end = dateKey(today);
  const year = dateKey(offsetDay(today, -364));
  const days = new Map<string, Activity[]>();
  const months = Array.from({ length: 6 }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth() - 5 + i, 1);
    return { date, key: dateKey(date).slice(0, 7), time: new Map<string, number>(), studied: 0, long: 0 };
  });
  const times = new Map<string, number>();
  const notes: Activity[] = [];
  for (const row of rows) {
    if ((moduleId && row.moduleId !== moduleId) || row.day > end) continue;
    if (row.day >= year) {
      const entries = days.get(row.day) ?? [];
      entries.push(row);
      days.set(row.day, entries);
    }
    if (row.sectionId !== null && row.day < end) notes.push(row);
    const key = row.day.slice(0, 7);
    for (const month of months) {
      if (key <= month.key) {
        month.studied += row.studiedDelta;
        month.long += row.longDelta;
      }
      if (month.key === key && row.activeMs > 0) {
        month.time.set(row.moduleId, (month.time.get(row.moduleId) ?? 0) + row.activeMs);
        times.set(row.moduleId, (times.get(row.moduleId) ?? 0) + row.activeMs);
      }
    }
  }
  // Prefer anniversaries, then monthly and weekly milestones.
  const lastWeek = dateKey(offsetDay(today, -7));
  const priority = (day: string) => day.slice(5) === end.slice(5) ? 0 :
    day.slice(8) === end.slice(8) ? 1 : day === lastWeek ? 2 : 3;
  notes.sort((a, b) => priority(a.day) - priority(b.day) || b.day.localeCompare(a.day) || b.words - a.words);
  const subjects = [...times].sort((a, b) => b[1] - a[1]);
  return { months, subjects, days, notes };
}
