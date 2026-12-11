import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "lucide-react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { LinkField, LinkPreview } from "../link-menu";
import { openPresentationLink } from "@/lib/presentation/links";
import { normalizeHref } from "@/lib/link-editor";
import { usePresentationValue } from "./state";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { ToolButton } from "../ui/tool-button";
const linkSelection = (snapshot: EditorSnapshot) => snapshot.selection;
export function PresentationLink({ editor }: { editor: PptxEditorInstance }) {
  usePresentationValue(editor, linkSelection);
  return <ToolButton label="Link" className="size-7" disabled={!editor.can({ type: "setLink", url: "https://example.com" }).ok} onClick={() => window.dispatchEvent(new CustomEvent("presentation-link", { detail: editor }))}><Link /></ToolButton>;
}
export function PresentationLinkEditor({ editor }: { editor: PptxEditorInstance }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ x: number; y: number; edit: boolean } | null>(null);
  useEffect(() => {
    const root = anchor.current?.closest(".presentation-editor"); if (!root) return;
    const open = (event?: Event) => { if (event instanceof CustomEvent && event.detail !== editor) return; const bounds = root.getBoundingClientRect(); setState({ x: Math.min(bounds.left + 24, window.innerWidth - 340), y: bounds.top + 76, edit: true }); };
    const key = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault(); event.stopPropagation();
      if (editor.can({ type: "setLink", url: "https://example.com" }).ok) open();
    };
    const click = (event: Event) => {
      if (!(event instanceof PointerEvent) || !(event.target instanceof Element) || !event.target.closest(".presentation-canvas")) return;
      requestAnimationFrame(() => { if (editor.snapshot().format?.link) setState({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 340)), y: Math.min(event.clientY + 16, window.innerHeight - 60), edit: false }); else setState(null); });
    };
    root.addEventListener("keydown", key, true); window.addEventListener("presentation-link", open); root.addEventListener("pointerup", click);
    return () => { root.removeEventListener("keydown", key, true); window.removeEventListener("presentation-link", open); root.removeEventListener("pointerup", click); };
  }, [editor]);
  useEffect(() => {
    if (!state) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !popup.current?.contains(event.target)) setState(null); };
    const selected = () => JSON.stringify([editor.snapshot().currentSlide, editor.snapshot().selection]);
    const target = selected();
    const unsubscribe = editor.subscribe(() => { if (selected() !== target) setState(null); });
    window.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("pointerdown", outside); unsubscribe(); };
  }, [editor, state]);
  const close = () => { setState(null); editor.focus(); };
  const remove = () => { editor.exec({ type: "setLink", url: null }); close(); };
  return <><span ref={anchor} hidden />{state && createPortal(<div ref={popup} className="floating-surface fixed z-50 max-w-[calc(100vw-16px)] rounded-lg p-2 shadow-md" style={{ left: Math.max(8, state.x), top: state.y }} onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") close(); }}>{state.edit ? <LinkField initial={editor.snapshot().format?.link ?? ""} canRemove={!!editor.snapshot().format?.link} onRemove={remove} onCancel={close} onLeave={close} onApply={input => { if (editor.exec({ type: "setLink", url: normalizeHref(input) }).ok) close(); }} /> : <LinkPreview onOpen={href => openPresentationLink(href, target => {
    const snapshot = editor.snapshot();
    const numbered = /^#slide-(\d+)$/.exec(target);
    const index = numbered ? Number(numbered[1]) - 1 : target === "#first-slide" ? 0 : target === "#last-slide" ? snapshot.slides.length - 1 : snapshot.currentSlide + (target === "#next-slide" ? 1 : -1);
    editor.goToSlide(Math.max(0, Math.min(snapshot.slides.length - 1, index)));
  })} href={editor.snapshot().format?.link ?? ""} onEdit={() => setState({ ...state, edit: true })} onRemove={remove} />}</div>, document.body)}</>;
}
