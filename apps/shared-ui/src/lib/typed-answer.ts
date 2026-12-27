import type { CardKind, CardPayload, Segment } from "@/lib/cards";

// "Type the answer": what a card expects, and how the typing compares with it.

const MAX_LENGTH = 500;

// The words of a face, or null when it holds something that cannot be typed.
function words(segments: Segment[]): string | null {
  let text = "";
  for (const segment of segments) {
    switch (segment.type) {
      case "text": text += segment.text; break;
      case "break": text += " "; break;
      case "block":
      case "cloze":
      case "hidden": {
        const inner = words(segment.children);
        if (inner === null) return null;
        text += segment.type === "block" ? ` ${inner} ` : inner;
        break;
      }
      default: return null;
    }
  }
  return text;
}

// The clozes this card asks for, wherever they sit in the text.
function askedClozes(segments: Segment[]): Segment[][] {
  return segments.flatMap(segment => segment.type === "cloze" ? [segment.children]
    : segment.type === "block" ? askedClozes(segment.children) : []);
}

const tidy = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();

export function expectedAnswer(kind: CardKind, back: CardPayload): string | null {
  if (!Array.isArray(back) || (kind !== "basic" && kind !== "cloze")) return null;
  const parts = (kind === "cloze" ? askedClozes(back) : [back]).map(words);
  if (parts.some(part => part === null)) return null;
  const answer = parts.map(part => tidy(part!)).filter(Boolean).join(", ");
  return answer && answer.length <= MAX_LENGTH ? answer : null;
}

export type AnswerPart = { text: string; match: boolean };

// Marks the longest run both share, then does the same on each side of it, as
// Anki does: whole words stay together instead of scattering over the answer.
function markShared(a: string[], b: string[], aShared: boolean[], bShared: boolean[],
  aFrom = 0, aTo = a.length, bFrom = 0, bTo = b.length) {
  let length = 0, aStart = 0, bStart = 0;
  let previous = new Uint16Array(bTo - bFrom + 1);
  for (let i = aFrom; i < aTo; i++) {
    const row = new Uint16Array(bTo - bFrom + 1);
    for (let j = bFrom; j < bTo; j++) {
      if (a[i] !== b[j]) continue;
      const run = row[j - bFrom + 1] = previous[j - bFrom] + 1;
      if (run > length) { length = run; aStart = i - run + 1; bStart = j - run + 1; }
    }
    previous = row;
  }
  if (!length) return;
  aShared.fill(true, aStart, aStart + length);
  bShared.fill(true, bStart, bStart + length);
  markShared(a, b, aShared, bShared, aFrom, aStart, bFrom, bStart);
  markShared(a, b, aShared, bShared, aStart + length, aTo, bStart + length, bTo);
}

function boundedAnswer(input: string) {
  const text = tidy(input);
  const letters: string[] = [];
  let offset = 0;
  for (const letter of text) {
    if (letters.length === MAX_LENGTH) break;
    letters.push(letter);
    offset += letter.length;
  }
  return { letters, excess: text.slice(offset) };
}

function parts(letters: string[], shared: boolean[], excess: string) {
  const result: AnswerPart[] = [];
  letters.forEach((letter, index) => {
    const last = result[result.length - 1];
    if (last && last.match === shared[index]) last.text += letter;
    else result.push({ text: letter, match: shared[index] });
  });
  if (excess) {
    const last = result[result.length - 1];
    if (last && !last.match) last.text += excess;
    else result.push({ text: excess, match: false });
  }
  return result;
}

// Case and surrounding spaces do not count. In `typed`, what does not match is
// wrong; in `expected`, it is missing.
export function compareAnswer(typed: string, expected: string) {
  const { letters: a, excess: aExcess } = boundedAnswer(typed);
  const { letters: b, excess: bExcess } = boundedAnswer(expected);
  const fold = (letter: string) => letter.toLocaleLowerCase();
  const aShared = a.map(() => false), bShared = b.map(() => false);
  markShared(a.map(fold), b.map(fold), aShared, bShared);
  return {
    correct: !aExcess && !bExcess && aShared.every(Boolean) && bShared.every(Boolean),
    typed: parts(a, aShared, aExcess),
    expected: parts(b, bShared, bExcess),
  };
}
