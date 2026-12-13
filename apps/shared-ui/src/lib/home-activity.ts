export type Activity = {
  moduleId: string;
  day: string;
  reviews: number;
};

export function homeModule(modules: { id: string }[], scope?: string) {
  return modules.find(module => module.id === scope)?.id;
}

export function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function offsetDay(today: Date, days: number) {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
}

export function homeActivity(rows: Activity[], today: Date, moduleId?: string) {
  const end = dateKey(today);
  const days = new Map<string, Activity[]>();
  for (const row of rows) {
    if ((moduleId && row.moduleId !== moduleId) || row.day > end || row.reviews <= 0) continue;
    const entries = days.get(row.day) ?? [];
    entries.push(row);
    days.set(row.day, entries);
  }
  return days;
}
