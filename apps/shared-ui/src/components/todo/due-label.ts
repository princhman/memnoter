import { dateKey, formatDue, formatDueLong } from "@/lib/todo-date";

// Each format builds an Intl formatter, far too slow to repeat for every row.
function remembered(format: typeof formatDue): typeof formatDue {
  const seen = new Map<string, string>();
  return (dueOn, today) => {
    const key = `${dueOn} ${dateKey(today)}`;
    let label = seen.get(key);
    if (label === undefined) seen.set(key, label = format(dueOn, today));
    return label;
  };
}

export const dueShort = remembered(formatDue);
export const dueLong = remembered(formatDueLong);
