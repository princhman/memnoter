import { useEffect } from "react";
import { toast } from "sonner";

export type Passage = { text: string; page?: number; ref?: string; path?: string };
type Reveal = (passage: Passage) => boolean;
const readers = new Map<string, Set<Reveal>>();

export function usePassage(id: string | undefined, reveal: Reveal) {
  useEffect(() => {
    if (!id) return;
    const group = readers.get(id) ?? new Set<Reveal>();
    readers.set(id, group);
    group.add(reveal);
    return () => {
      group.delete(reveal);
      if (!group.size) readers.delete(id);
    };
  }, [id, reveal]);
}

// Navigation, PDF text layers and editor startup finish independently.
let request = 0;
export async function revealPassage(passage: Passage, id?: string, note?: () => Promise<boolean>) {
  const current = ++request;
  CSS.highlights?.delete("agent-source");
  for (let attempt = 0; attempt < 80 && current === request; attempt++) {
    if (note && await note()) return;
    if (id && [...readers.get(id) ?? []].some(show => show(passage))) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (current === request) toast.error("Could not find the quoted passage. The source may have changed.");
}

// Match across formatting spans and PDF text runs without modifying the editor DOM.
export function highlight(root: Element | null | undefined, quote: string) {
  if (!root || !root.getClientRects().length) return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const runs: { node: Text; start: number }[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) text += "\n";
    if (!(node instanceof Text) || !node.length) continue;
    runs.push({ node, start: text.length });
    text += node.data;
  }
  const pattern = quote.trim().split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const match = new RegExp(pattern).exec(text);
  if (!match) return false;
  const end = match.index + match[0].length;
  const first = runs.find(run => run.start + run.node.length > match.index);
  const last = runs.find(run => run.start + run.node.length >= end);
  if (!first || !last) return false;
  const range = new Range();
  range.setStart(first.node, match.index - first.start);
  range.setEnd(last.node, end - last.start);
  first.node.parentElement?.scrollIntoView({ block: "center" });
  if (CSS.highlights) CSS.highlights.set("agent-source", new Highlight(range));
  else {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  return true;
}
