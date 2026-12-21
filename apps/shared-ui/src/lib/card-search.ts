import type { BrowseCardTerm, BrowserCardState, CardFlag } from "./card-state";

const states: Readonly<Record<string, BrowserCardState | undefined>> = {
  new: "new", due: "due", learn: "learning", review: "review",
  suspended: "suspended", buried: "buried", leech: "leech",
};

const comparisons = { "<": "lt", "<=": "le", "=": "eq", "!=": "ne", ">=": "ge", ">": "gt" } as const;

function keyword(field: string, value: string): BrowseCardTerm | undefined {
  switch (field.toLowerCase()) {
    case "is": {
      const state = states[value.toLowerCase()];
      if (state && Object.prototype.hasOwnProperty.call(states, value.toLowerCase())) return { kind: "state", value: state };
      break;
    }
    case "deck": if (value) return { kind: "module", value }; break;
    case "tag": if (value) return { kind: "tag", value }; break;
    case "flag": if (/^[0-7]$/.test(value)) return { kind: "flag", value: Number(value) as CardFlag }; break;
    case "prop": {
      const match = /^(lapses|ivl|due)(<=|>=|!=|=|<|>)(-?\d+)$/i.exec(value);
      if (!match) break;
      const [, key, operator, input] = match;
      const numeric = Number(input);
      const property = key.toLowerCase() === "ivl" ? "interval" : key.toLowerCase() as "lapses" | "due";
      if (Math.abs(numeric) > 365_000 || (property !== "due" && numeric < 0)) break;
      const comparison = comparisons[operator as keyof typeof comparisons];
      return { kind: "property", property, comparison, value: numeric };
    }
  }
}

// A colon outside quotes starts a qualifier. Quotes may enclose a whole
// phrase or a qualifier's value. A dash negates one term.
export function parseCardSearch(input: string): { terms: BrowseCardTerm[]; invalid?: string } {
  const terms: BrowseCardTerm[] = [];
  let invalid: string | undefined;
  let index = 0;
  while (index < input.length && terms.length < 50) {
    if (/\s/.test(input[index])) { index++; continue; }
    const start = index;
    const negate = input[index] === "-";
    if (negate) index++;
    let quoted = false;
    let qualifier = -1;
    let text = "";
    while (index < input.length && (quoted || !/\s/.test(input[index]))) {
      const char = input[index++];
      if (char === '"') quoted = !quoted;
      else if (char === "\\" && (input[index] === '"' || input[index] === "\\")) text += input[index++];
      else {
        if (!quoted && char === ":" && qualifier < 0) qualifier = text.length;
        text += char;
      }
    }
    const term: BrowseCardTerm | undefined = quoted || !text.trim() ? undefined : qualifier < 0
      ? { kind: "text", value: text }
      : keyword(text.slice(0, qualifier), text.slice(qualifier + 1));
    if (term) terms.push(negate ? { ...term, negate } : term);
    else invalid ??= input.slice(start, index);
  }
  if (index < input.length) invalid ??= "Terms after the first 50";
  return { terms, invalid };
}
