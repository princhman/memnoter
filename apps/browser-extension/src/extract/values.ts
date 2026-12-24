import type { CslDate, CslName } from "../types.ts";

export const clean = (value: unknown): string | undefined => {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  return text || undefined;
};

const ORGANISATION =
  /\b(university|institute|organi[sz]ation|association|society|committee|council|agency|ministry|department|foundation|consortium|collaboration|team|staff|editors?|news|press|group|inc|ltd|llc)\b/i;

/** "Family, Given", "Given Family" or an organisation's name. */
export function parseName(value: string, organisation = false): CslName | undefined {
  const text = clean(value)?.replace(/^by\s+/i, "");
  if (!text || /^(https?:|@)/i.test(text)) return undefined;
  if (organisation || ORGANISATION.test(text)) return { literal: text };
  const comma = text.indexOf(",");
  if (comma > 0) {
    const family = text.slice(0, comma).trim();
    const given = text.slice(comma + 1).trim();
    return given ? { family, given } : { family };
  }
  const words = text.split(" ");
  if (words.length === 1) return { literal: text };
  // Vancouver style, as in "Polack FP": initials follow the family name.
  if (/^[A-Z]{1,3}$/.test(words[words.length - 1]) && /\p{Ll}/u.test(words[0])) {
    return { family: words.slice(0, -1).join(" "), given: words[words.length - 1] };
  }
  let start = words.length - 1;
  // Keep surname particles with the family name: "Ludwig van Beethoven".
  while (start > 1 && /^(van|von|de|del|da|di|du|la|le|der|den)$/i.test(words[start - 1])) start--;
  return { family: words.slice(start).join(" "), given: words.slice(0, start).join(" ") };
}

/** A byline holding several people: "A Smith, B Jones and C Wu". */
export function parseByline(value: string): CslName[] {
  const text = clean(value)?.replace(/^by\s+/i, "");
  if (!text) return [];
  let parts = text.split(/\s*(?:;|\s&\s|\sand\s)\s*/i);
  parts = parts.flatMap((part) => {
    const pieces = part.split(/\s*,\s*/).filter(Boolean);
    // A comma separates people only when each piece is a full name.
    return pieces.length > 1 && pieces.every((piece) => piece.includes(" ")) ? pieces : [part];
  });
  return parts.map((part) => parseName(part)).filter((name): name is CslName => !!name);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function date(year: number, month?: number, day?: number): CslDate | undefined {
  if (year < 1000 || year > 2999) return undefined;
  const parts = [year];
  if (month && month >= 1 && month <= 12) {
    parts.push(month);
    if (day && day >= 1 && day <= 31) parts.push(day);
  }
  return { "date-parts": [parts] };
}

export function parseDate(value: unknown): CslDate | undefined {
  const text = clean(value);
  if (!text) return undefined;
  let match = text.match(/^(\d{4})\s+([a-z]{3,})\.?(?:\s+(\d{1,2}))?/i);
  if (match) return date(+match[1], MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1, +match[3]);
  match = text.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?(?!\d)/);
  if (match) return date(+match[1], +match[2], +match[3]);
  match = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (match) return date(+match[1], +match[2], +match[3]);
  // "12/31/2020", or day first when the first number cannot be a month.
  match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (match) return +match[1] > 12 ? date(+match[3], +match[2], +match[1]) : date(+match[3], +match[1], +match[2]);
  match = text.match(/(?:(\d{1,2})(?:st|nd|rd|th)?\s+)?\b([a-z]{3,})\.?\s+(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?(\d{4})/i);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    if (month) return date(+match[4], month, +(match[1] ?? match[3]));
  }
  const year = text.match(/\b(1[5-9]\d\d|20\d\d)\b/);
  return year ? date(+year[1]) : undefined;
}

export function today(now = new Date()): CslDate {
  return { "date-parts": [[now.getFullYear(), now.getMonth() + 1, now.getDate()]] };
}

export function findDoi(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let text = value;
  try {
    text = decodeURIComponent(value);
  } catch {
    // A stray percent sign: search the text as written.
  }
  const match = text.match(/\b10\.\d{4,9}\/[^\s"'<>?#&]+/);
  return match?.[0].replace(/(\/(full|abstract|pdf|epdf)|[.,;:)\]}]+)+$/i, "");
}
