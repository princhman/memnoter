import { Link } from "lucide-react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { LinkField } from "../link-menu";
import { normalizeHref } from "@/lib/link-editor";
import { Picker } from "../document-pickers";
export function PresentationLink({ editor }: { editor: PptxEditorInstance }) {
  return <Picker label="Link" icon={<Link className="size-4" />} disabled={!editor.can({ type: "setLink", url: "https://example.com" }).ok}>{close => <LinkField initial={editor.snapshot().format?.link ?? ""} canRemove={!!editor.snapshot().format?.link} onRemove={() => { editor.exec({ type: "setLink", url: null }); close(); editor.focus(); }} onCancel={close} onLeave={close} onApply={input => { const result = editor.exec({ type: "setLink", url: normalizeHref(input) }); if (result.ok) close(); editor.focus(); }} />}</Picker>;
}
