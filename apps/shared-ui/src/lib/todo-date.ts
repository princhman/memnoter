export function dateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const alternatives = (names: string[]) => names.map(name => name.length === 3 ? name : `(?:${name}|${name.slice(0, 3)})`).join("|");
const weekday = alternatives(weekdays);
const month = alternatives(months);
const datePhrase = `((?:(by|on|due)\\s+)?(today|tod|tonight|tomorrow|tmrw|tmr|next week|(?:next\\s+)?(?:${weekday})|in\\s+\\d+\\s+(?:days?|weeks?)|(?:in\\s+)?\\d+[dw]|\\d{1,2}\\s+(?:${month})|(?:${month})\\s+\\d{1,2}|\\d{1,2}/\\d{1,2}|\\d{4}-\\d{2}-\\d{2}))`;
const dateSuffix = new RegExp(`(?:^|\\s)${datePhrase}$`, "i");
// The same phrases inside the text, followed by more words.
const dateInside = new RegExp(`(?:^|\\s)${datePhrase}(?=\\s)`, "gi");
// Short words that are usually just words ("sat on it", "tod"), unless "by", "on"
// or "due" says they are a date.
const ambiguousInside = new RegExp(`^(?:tod|${weekdays.map(day => day.slice(0, 3)).join("|")})$`, "i");

function calendarDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

function afterDays(now: Date, days: number) {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return date;
}

function resolveDate(phrase: string, now: Date): Date | null {
  const words = phrase.toLowerCase().split(/\s+/);
  const normalized = words.join(" ");
  if (["today", "tod", "tonight"].includes(normalized)) return now;
  if (["tomorrow", "tmrw", "tmr"].includes(normalized)) return afterDays(now, 1);
  if (normalized === "next week") return afterDays(now, 7);

  const lastWord = words[words.length - 1];
  const namedDay = weekdays.findIndex(name => name === lastWord || name.slice(0, 3) === lastWord);
  if (namedDay !== -1) {
    if (words[0] === "next") return afterDays(now, 7 - (now.getDay() + 6) % 7 + (namedDay + 6) % 7);
    return afterDays(now, (namedDay - now.getDay() + 7) % 7 || 7);
  }
  const relative = /^(?:in )?(\d+) ?([dw])(?:ays?|eeks?)?$/.exec(normalized);
  if (relative) return afterDays(now, Number(relative[1]) * (relative[2] === "w" ? 7 : 1));

  if (normalized.includes("-")) {
    const [year, month, day] = normalized.split("-").map(Number);
    return calendarDate(year, month, day);
  }

  let day: number;
  let monthNumber: number;
  if (normalized.includes("/")) {
    const fields = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "numeric" })
      .formatToParts(now);
    const monthFirst = fields.find(part => part.type === "day" || part.type === "month")?.type === "month";
    const [first, second] = normalized.split("/").map(Number);
    [monthNumber, day] = monthFirst ? [first, second] : [second, first];
  } else {
    const namedMonth = words.find(word => /^[a-z]/.test(word));
    monthNumber = months.findIndex(name => name === namedMonth || name.slice(0, 3) === namedMonth) + 1;
    day = Number(words.find(word => /^\d/.test(word)));
  }
  // Check against a leap year so 29 Feb can roll forward to its next occurrence.
  if (!calendarDate(2000, monthNumber, day)) return null;
  const year = now.getFullYear();
  for (let candidate = year; candidate <= year + 8; candidate++) {
    const date = calendarDate(candidate, monthNumber, day);
    if (date && dateKey(date) >= dateKey(now)) return date;
  }
  return null;
}

function readPhrase(prefix: string | undefined, phrase: string, now: Date) {
  const duration = /^(in\s+)?\d+([dw])$/i.exec(phrase);
  if (duration && (!/[dw]/.test(duration[2]) || (!duration[1] && prefix !== "by"))) return null;
  if (!prefix && /^[A-Z]{3}$/.test(phrase) && weekdays.some(day => day.slice(0, 3) === phrase.toLowerCase())) return null;
  const date = resolveDate(phrase, now);
  if (!date || !Number.isFinite(date.getTime()) || date.getFullYear() > 9999) return null;
  // A todo cannot be scheduled for a day that has passed.
  if (dateKey(date) < dateKey(now)) return null;
  return dateKey(date);
}

// A date phrase at the end of the text, or else the last one inside it.
export function parseTrailingDate(
  text: string,
  now: Date,
  // What the title is cut from, when `text` has parts blanked out.
  original = text,
): { start: number; end: number; dueOn: string; title: string } | null {
  const trimmedEnd = text.trimEnd();
  const match = dateSuffix.exec(trimmedEnd);
  if (match) {
    const start = trimmedEnd.length - match[1].length;
    const title = original.slice(0, start).trim();
    const dueOn = title ? readPhrase(match[2]?.toLowerCase(), match[3], now) : null;
    if (dueOn) return { start, end: trimmedEnd.length, dueOn, title };
  }
  const inside = Array.from(trimmedEnd.matchAll(dateInside)).reverse();
  for (const found of inside) {
    const prefix = found[2]?.toLowerCase();
    if (!prefix && ambiguousInside.test(found[3])) continue;
    const end = found.index + found[0].length;
    const start = end - found[1].length;
    const title = `${original.slice(0, start)} ${original.slice(end)}`.replace(/\s+/g, " ").trim();
    const dueOn = title ? readPhrase(prefix, found[3], now) : null;
    if (dueOn) return { start, end, dueOn, title };
  }
  return null;
}

const displayDate = (dueOn: string) => calendarDate(...dueOn.split("-").map(Number) as [number, number, number]);

export function formatDue(dueOn: string, now: Date): string {
  if (dueOn === dateKey(now)) return "Today";
  if (dueOn === dateKey(afterDays(now, 1))) return "Tomorrow";
  const date = displayDate(dueOn);
  if (!date) return dueOn;
  if (dueOn > dateKey(now) && dueOn <= dateKey(afterDays(now, 6))) {
    return new Intl.DateTimeFormat("en-GB", { weekday: "long" }).format(date);
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(date);
}

export function formatDueLong(dueOn: string, now: Date): string {
  const date = displayDate(dueOn);
  if (!date) return dueOn;
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" }).format(date);
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(date);
  return `${weekday} ${day}`;
}
