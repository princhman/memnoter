import { useState } from "react";
import type { Node } from "@tiptap/pm/model";
import { expectImageAttrs } from "@stll/folio-core/prosemirror/attrs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function ImageDescriptionDialog({ node, onClose, onApply }: { node: Node; onClose: () => void; onApply: (alt: string, title: string) => void }) {
  const attrs = expectImageAttrs(node);
  const [alt, setAlt] = useState(attrs.alt ?? "");
  const [title, setTitle] = useState(attrs.title ?? "");
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="sm:max-w-sm">
    <DialogHeader><DialogTitle>Alt text and title</DialogTitle></DialogHeader>
    <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); onApply(alt, title); }}>
      <label className="flex flex-col gap-1 text-sm">Alt text<Input value={alt} onChange={event => setAlt(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm">Title<Input value={title} onChange={event => setTitle(event.target.value)} /></label>
      <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit">Apply</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
