// A todo's title stays plain text, with each mention written as "@Label", so
// apps that know nothing of mentions show it as it was typed. `mentions` says
// what those words point to, in the order they appear.
import type { MentionRef } from "./agent/mention-parts.ts";

export type TodoText = { title: string; mentions: MentionRef[] };
export type TitlePart = { at: number; text: string; mention?: MentionRef };

// A mention whose words have since been edited away is left out.
export function titleParts(title: string, mentions: MentionRef[] = []): TitlePart[] {
  const parts: TitlePart[] = [];
  let at = 0;
  for (const mention of mentions) {
    const text = `@${mention.label}`;
    const found = title.indexOf(text, at);
    if (found < 0) continue;
    if (found > at) parts.push({ at, text: title.slice(at, found) });
    parts.push({ at: found, text, mention });
    at = found + text.length;
  }
  if (at < title.length) parts.push({ at, text: title.slice(at) });
  return parts;
}

// The title with mentions blanked, so a date is never read out of a name.
export const withoutMentions = ({ title, mentions }: TodoText) =>
  titleParts(title, mentions).map(part => part.mention ? "\u25a1".repeat(part.text.length) : part.text).join("");
