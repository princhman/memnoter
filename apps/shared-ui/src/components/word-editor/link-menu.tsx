import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { EditorView } from "@tiptap/pm/view";
import { TextSelection, type Command } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { LinkField, LinkPreview } from "@/components/link-menu";
import { normalizeHref } from "@/lib/link-editor";
import { PAINTED_RANGE_SELECTOR, readPaintedStart, readPaintedEnd } from "@stll/folio-core/utils/paintedPositions";
import { surfaceClass } from "@/components/ui/surface";
import type { WordControlsProps } from "./toolbar/shared";

export function WordLinkMenu({ editor, selection, editing, setEditing, run }: Pick<WordControlsProps, "editor" | "selection"> & { editing: boolean; setEditing: (value: boolean) => void; run: (command: Command) => void }) {
  const [link, setLink] = useState<{ href: string; anchor: HTMLElement } | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = () => { setEditing(false); setLink(null); editor.current?.focus(); };
  useEffect(() => {
    const host = editor.current?.getScrollRoot()?.closest(".word-editor");
    if (!host) return;
    const click = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const data: unknown = event.detail;
      if (!data || typeof data !== "object" || !("href" in data) || typeof data.href !== "string" || !("anchorEl" in data) || !(data.anchorEl instanceof HTMLElement)) return;
      const span = data.anchorEl.closest<HTMLElement>(PAINTED_RANGE_SELECTOR);
      const view = editor.current?.getEditorRef()?.getActiveView();
      const from = span ? readPaintedStart(span) : undefined, to = span ? readPaintedEnd(span) : undefined;
      if (view && from !== undefined && to !== undefined) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(from + 1, to))));
      setEditing(false); setLink({ href: data.href, anchor: data.anchorEl });
    };
    host.addEventListener("word-link-menu", click);
    return () => host.removeEventListener("word-link-menu", click);
  }, [editor, selection, setEditing]);
  useEffect(() => {
    if (!link && !editing) { setPosition(null); return; }
    let frame = 0;
    const update = () => {
      frame = 0;
      const host = editor.current?.getScrollRoot();
      const anchor = link?.anchor ?? host?.querySelector('[data-testid="caret"]');
      const rect = anchor?.getBoundingClientRect() ?? host?.getBoundingClientRect();
      if (!rect) return;
      const bounds = root.current?.getBoundingClientRect();
      setPosition({ left: Math.max(8, Math.min(rect.left, innerWidth - (bounds?.width ?? 340) - 8)), top: Math.max(8, Math.min(rect.bottom + 8, innerHeight - (bounds?.height ?? 36) - 8)) });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    schedule();
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) { setLink(null); setEditing(false); } };
    document.addEventListener("pointerdown", outside); document.addEventListener("scroll", schedule, true); window.addEventListener("resize", schedule);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("pointerdown", outside); document.removeEventListener("scroll", schedule, true); window.removeEventListener("resize", schedule); };
  }, [editor, link, editing, setEditing]);
  if (!link && !editing) return null;
  const view = editor.current?.getEditorRef()?.getActiveView();
  const href = link?.href ?? (view ? commands.getHyperlinkAttrs(view.state)?.href : "") ?? "";
  const remove = () => { if (view && selectWordLink(view, href)) run(commands.removeHyperlink); close(); };
  return createPortal(<div ref={root} className={`${surfaceClass} fixed z-50 flex w-max max-w-[calc(100vw-16px)] items-center gap-0.5 p-1 [&>*]:min-w-0`} style={{ ...position, visibility: position ? undefined : "hidden" }} onKeyDown={event => { if (event.key === "Escape") close(); event.stopPropagation(); }}>
    {editing ? <LinkField initial={href} canRemove={!!href} onRemove={remove} onCancel={close} onLeave={() => { setEditing(false); setLink(null); }} onApply={value => {
      const next = normalizeHref(value);
      if (!next) { remove(); return; }
      if (link) { if (view && selectWordLink(view, href)) run(commands.setHyperlink(next)); }
      else if (view?.state.selection.empty) run(commands.insertHyperlink(value.trim(), next));
      else run(commands.setHyperlink(next));
      close();
    }} /> : <LinkPreview href={href} onEdit={() => setEditing(true)} onRemove={remove} />}
  </div>, document.body);
}

export function selectWordLink(view: EditorView, href: string) {
  const { $from } = view.state.selection;
  const ranges: { from: number; to: number }[] = [];
  $from.parent.forEach((node, offset) => {
    if (!node.marks.some(mark => mark.type.name === "hyperlink" && mark.attrs.href === href)) return;
    const from = $from.start() + offset, to = from + node.nodeSize;
    const previous = ranges[ranges.length - 1];
    if (previous?.to === from) previous.to = to; else ranges.push({ from, to });
  });
  const range = ranges.find(range => range.from <= $from.pos && range.to >= $from.pos);
  if (!range) return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, range.from, range.to)));
  return true;
}
