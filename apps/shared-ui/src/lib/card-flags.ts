import type { CardFlag } from "./card-state";

const NAMES = ["No flag", "Red", "Orange", "Green", "Blue", "Pink", "Turquoise", "Purple"] as const;
export const CARD_FLAGS = NAMES.map((name, flag) => ({ flag: flag as CardFlag, name }));
