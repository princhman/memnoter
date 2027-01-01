// A person's name is whatever they or their mail app say it is. It is shown, never
// trusted.
import { oneLine } from "../markdown";

export const MAX_NAME = 80;

// An address or a web address is not a name.
const NOT_A_NAME = /@|:\/\/|\bwww\.|[\p{L}\p{N}-]\.(com|net|org|io|app|dev|co|ru|de|uk|info|biz|xyz)\b/iu;

/** The name a From header gives, or "" when it gives none worth keeping. */
export function displayName(name: string | undefined, address: string) {
  // Characters that reorder text could disguise what stands next to the name.
  const value = Array.from(oneLine((name ?? "").replace(/[\u202a-\u202e\u2066-\u2069]/g, "")))
    .slice(0, MAX_NAME)
    .join("")
    .trim();
  return value.toLowerCase() === address.toLowerCase() || NOT_A_NAME.test(value) ? "" : value;
}

const WORD = /^\p{L}[\p{L}\p{M}]*(['’-]\p{L}[\p{L}\p{M}]*)*$/u;
const TITLES = /^(mr|mrs|ms|miss|mx|dr|prof|sir)$/i;

/** "Hi," becomes "Hi Anna," when the first word of their name looks like one. */
export function addressed(greeting: string, name = "") {
  const [first = ""] = name.trim().split(/\s+/);
  const length = Array.from(first).length;
  if (length < 2 || length > 30 || !WORD.test(first) || TITLES.test(first)) return greeting;
  return greeting.replace(/[,!:.]?\s*$/, (end) => ` ${first}${end}`);
}
