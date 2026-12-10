import type { Node } from "@tiptap/pm/model";
import { expectImageAttrs } from "@stll/folio-core/prosemirror/attrs";
import { ImageDescriptionFields } from "../../image-description-dialog";

export function ImageDescriptionDialog({ node, onClose, onApply }: { node: Node; onClose: () => void; onApply: (alt: string, title: string) => void }) {
  const attrs = expectImageAttrs(node);
  return <ImageDescriptionFields initialAlt={attrs.alt ?? ""} initialTitle={attrs.title ?? ""} onClose={onClose} onApply={onApply} />;
}
