import { openExternalLink } from "../backend";

/** Shared by the editor's link preview and presentation mode. */
export function openPresentationLink(href: string, slide: (target: string) => void) {
  if (/^#(?:slide-[1-9]\d{0,5}|(?:next|previous|first|last)-slide)$/.test(href)) { slide(href); return; }
  try {
    const url = new URL(href);
    if (["http:", "https:", "mailto:"].includes(url.protocol)) openExternalLink(url.href);
  } catch { /* Unresolved file links have no action. */ }
}
