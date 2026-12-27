import { isTauri } from "./backend";

// The faces an ordinary note waits for. Left to load on the first open, each
// one lays the whole note out again. The sample character picks the subset.
const NOTE_FONTS = [
  ['16px "Inter Variable"', "a"],
  ['16px "DM Sans Variable"', "a"],
  ["16px Arrows", "\u2192"],
  ["16px KaTeX_Main", "a"],
  ["bold 16px KaTeX_Main", "a"],
  ["italic 16px KaTeX_Math", "a"],
  ["16px KaTeX_Size2", "\u222b"],
] as const;

// Only the desktop app, where the files ship inside it: a browser would
// download them, and iPhone and iPad open notes in another host.
export function preloadNoteFontsWhenIdle() {
  if (!isTauri()) return;
  const load = () => {
    for (const [font, sample] of NOTE_FONTS) void document.fonts.load(font, sample).catch(() => {});
  };
  // After the first screen is painted. WebKit has no requestIdleCallback.
  requestAnimationFrame(() => setTimeout(() => {
    if (window.requestIdleCallback) window.requestIdleCallback(load);
    else setTimeout(load, 200);
  }));
}
