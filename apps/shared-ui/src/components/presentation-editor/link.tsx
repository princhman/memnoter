import { useEffect, useRef } from "react";
import { Link } from "lucide-react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { LinkField } from "../link-menu";
import { normalizeHref } from "@/lib/link-editor";
import { Picker } from "../document-pickers";
export function PresentationLink({ editor }: { editor: PptxEditorInstance }) {
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = anchor.current?.closest(".presentation-editor");
    if (!root) return;
    const key = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault(); event.stopPropagation();
      anchor.current?.querySelector<HTMLButtonElement>("button")?.click();
    };
    root.addEventListener("keydown", key, true);
    return () => root.removeEventListener("keydown", key, true);
  }, []);
  return <span ref={anchor} className="contents"><Picker label="Link" icon={<Link className="size-4" />} disabled={!editor.can({ type: "setLink", url: "https://example.com" }).ok}>{close => <LinkField initial={editor.snapshot().format?.link ?? ""} canRemove={!!editor.snapshot().format?.link} onRemove={() => { editor.exec({ type: "setLink", url: null }); close(); editor.focus(); }} onCancel={close} onLeave={close} onApply={input => { const result = editor.exec({ type: "setLink", url: normalizeHref(input) }); if (result.ok) close(); editor.focus(); }} />}</Picker></span>;
}
