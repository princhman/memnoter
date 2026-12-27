import { openExternalLink, postNativeEvent } from "@/lib/backend";
import { mentionPage, mentionPageRange, mentionTarget } from "@/lib/mention";
import { stopScrollRestore } from "@/lib/view-persistence";
import { headingId } from "@/lib/outline";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { revealOutlineTarget } from "./commands";
import type { MentionReference } from "./protocol";
import { sectionToTop } from "./scroll";

export function navigateMention(editor: Editor, { kind, nodeId }: MentionReference) {
  if (!nodeId || (kind !== "heading" && kind !== "image")) return false;
  let destination: number | undefined;
  editor.state.doc.descendants((node, pos) => {
    if (destination !== undefined) return false;
    if (kind === "heading" ? node.type.name === "heading" && headingId(node) === nodeId
      : (node.type.name === "image" || node.type.name === "inlineImage") && node.attrs.imageId === nodeId) destination = pos;
  });
  if (destination === undefined) return false;
  stopScrollRestore();
  revealOutlineTarget(editor, destination);
  if (kind === "heading") editor.commands.setTextSelection(destination + 1);
  else editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, destination)));
  sectionToTop(editor, destination);
  return true;
}

// Keep WebKit and ProseMirror from placing a caret before a link's click.
// Let WebKit distinguish taps from scrolling and long presses.
export function observeNoteLinks(root: HTMLElement, openFile: (id: string, page?: number) => void) {
  const handle = (event: MouseEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLElement>("a[href], [data-mention], [data-pdf-destination]");
    if (!link || !root.contains(link)) return;
    if (event.type !== "click") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (link.hasAttribute("data-pdf-destination")) return; // Caption owns navigation.
    event.preventDefault();
    if (link instanceof HTMLAnchorElement) {
      if (/^(https?:|mailto:)/i.test(link.href)) openExternalLink(link.href);
      return;
    }
    let target;
    try { target = mentionTarget(JSON.parse(link.dataset.target ?? "null")); } catch { return; }
    if (!target) return;
    if (target.kind === "file" || target.kind === "pdf-page") {
      openFile(target.id, mentionPage(target.locator) ?? mentionPageRange(target.locator)?.start);
    } else if (target.nodeId && (target.kind === "heading" || target.kind === "image" ||
        target.kind === "question" || target.kind === "worksheet")) {
      postNativeEvent("openModule", { moduleId: target.id, reference: { kind: target.kind, nodeId: target.nodeId } });
    } else if (target.kind === "module" || target.kind === "heading" || target.kind === "image") {
      postNativeEvent("openModule", { moduleId: target.id });
    }
  };
  // WebKit can suppress the compatibility click inside an editable node.
  // Cancel only a completed tap, never the start of a scroll or pinch.
  let tap: { link: HTMLElement; x: number; y: number } | undefined;
  const reset = () => { tap = undefined; };
  const start = (event: TouchEvent) => {
    const link = event.target instanceof Element && event.target.closest<HTMLElement>("a[href], [data-mention], [data-pdf-destination]");
    const point = event.touches[0];
    tap = link && event.touches.length === 1 ? { link, x: point.clientX, y: point.clientY } : undefined;
  };
  const move = (event: TouchEvent) => {
    const point = event.changedTouches[0];
    if (tap && Math.hypot(tap.x - point.clientX, tap.y - point.clientY) > 10) reset();
  };
  const end = (event: TouchEvent) => {
    move(event);
    if (!tap || !event.cancelable) return;
    event.preventDefault();
    tap.link.click();
    reset();
  };
  root.addEventListener("touchstart", start, true);
  root.addEventListener("touchmove", move, true);
  root.addEventListener("touchcancel", reset, true);
  root.addEventListener("touchend", end, { capture: true, passive: false });
  const events = ["pointerdown", "mousedown", "click"] as const;
  for (const type of events) root.addEventListener(type, handle, true);
  return () => {
    root.removeEventListener("touchstart", start, true);
    root.removeEventListener("touchmove", move, true);
    root.removeEventListener("touchcancel", reset, true);
    root.removeEventListener("touchend", end, true);
    for (const type of events) root.removeEventListener(type, handle, true);
  };
}
