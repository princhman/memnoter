import type { CardFlag } from "./card-state";

export const REVIEW_CARD_KEYS = {
  suspend: "@",
  bury: "-",
  flag: (flag: CardFlag) => `Mod-${flag}`,
};

type KeyEvent = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

// Anki's review keys for the card on screen. Symbols are matched as typed, as
// layouts place them differently (AltGr reports Control and Alt). Flag numbers
// are matched by the physical key too: French layouts type "&" unshifted on 1.
export function reviewCardKey(event: KeyEvent): { action: "suspend" | "bury" } | { flag: CardFlag } | null {
  const { key, code, metaKey, ctrlKey, altKey, shiftKey } = event;
  if (metaKey !== ctrlKey && !altKey && !shiftKey) {
    const digit = /^Digit([1-7])$/.exec(code)?.[1] ?? (/^[1-7]$/.test(key) ? key : undefined);
    if (digit) return { flag: Number(digit) as CardFlag };
  }
  if (metaKey || ctrlKey && !altKey) return null;
  if (key === "@" || key === "!") return { action: "suspend" };
  if (key === "-" && !ctrlKey && !altKey) return { action: "bury" };
  return null;
}
