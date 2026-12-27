import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "lucide-react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { LinkField, LinkPreview } from "../link-menu";
import { openPresentationLink } from "@/lib/presentation/links";
import { normalizeHref } from "@/lib/link-editor";
import { usePresentationValue } from "./state";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { surfaceClass } from "../ui/surface";
import { ToolButton } from "../ui/tool-button";
import { presentationHint } from "./shortcuts";
const linkSelection = (snapshot: EditorSnapshot) => snapshot.selection;
export function PresentationLink({ editor }: { editor: PptxEditorInstance }) {
  usePresentationValue(editor, linkSelection);
  return <ToolButton label="Link" hint={presentationHint("link")} className="size-7" disabled={!editor.can({ type: "setLink", url: "https://example.com" }).ok} onClick={() => window.dispatchEvent(new CustomEvent("presentation-link", { detail: editor }))}><Link /></ToolButton>;
}
export function PresentationLinkEditor({ editor }: { editor: PptxEditorInstance }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ x: number; y: number; edit: boolean } | null>(null);
  useEffect(() => {
    const root = anchor.current?.closest(".presentation-editor"); if (!root) return;
    const open = (event?: Event) => { if (event instanceof CustomEvent && event.detail !== editor) return; const bounds = root.getBoundingClientRect(); setState({ x: bounds.left + 24, y: bounds.top + 76, edit: true }); };
    const click = (event: Event) => {
      if (!(event instanceof PointerEvent) || !(event.target instanceof Element) || !event.target.closest(".presentation-canvas")) return;
      requestAnimationFrame(() => { if (editor.snapshot().format?.link) setState({ x: event.clientX, y: event.clientY + 16, edit: false }); else setState(null); });
    };
    window.addEventListener("presentation-link", open); root.addEventListener("pointerup", click);
    return () => { window.removeEventListener("presentation-link", open); root.removeEventListener("pointerup", click); };
  }, [editor]);
  useLayoutEffect(() => {
    const panel = popup.current;
    if (!panel || !state) return;
    const place = () => {
      panel.style.left = `${Math.max(8, Math.min(state.x, window.innerWidth - panel.offsetWidth - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(state.y, window.innerHeight - panel.offsetHeight - 8))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [state]);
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
  return <><span ref={anchor} hidden />{state && createPortal(<div ref={popup} className={`${surfaceClass} fixed z-50 w-max max-w-[calc(100vw-16px)] p-1`} onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") close(); }}>{state.edit ? <LinkField initial={editor.snapshot().format?.link ?? ""} canRemove={!!editor.snapshot().format?.link} onRemove={remove} onCancel={close} onLeave={close} onApply={input => { if (editor.exec({ type: "setLink", url: normalizeHref(input) }).ok) close(); }} /> : <LinkPreview onOpen={href => openPresentationLink(href, target => {
    const snapshot = editor.snapshot();
    const numbered = /^#slide-(\d+)$/.exec(target);
    const index = numbered ? Number(numbered[1]) - 1 : target === "#first-slide" ? 0 : target === "#last-slide" ? snapshot.slides.length - 1 : snapshot.currentSlide + (target === "#next-slide" ? 1 : -1);
    editor.goToSlide(Math.max(0, Math.min(snapshot.slides.length - 1, index)));
  })} href={editor.snapshot().format?.link ?? ""} onEdit={() => setState({ ...state, edit: true })} onRemove={remove} />}</div>, document.body)}</>;
}
