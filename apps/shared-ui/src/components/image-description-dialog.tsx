import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function ImageDescriptionFields({ initialAlt, initialTitle, onClose, onApply }: { initialAlt: string; initialTitle: string; onClose: () => void; onApply: (alt: string, title: string) => void }) {
  const [alt, setAlt] = useState(initialAlt);
  const [title, setTitle] = useState(initialTitle);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="sm:max-w-sm">
    <DialogHeader><DialogTitle>Alt text and title</DialogTitle></DialogHeader>
    <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); onApply(alt, title); }}>
      <label className="flex flex-col gap-1 text-sm">Alt text<Input placeholder="Describe the image" className="any-pointer-coarse:h-11 any-pointer-coarse:text-base" value={alt} onChange={event => setAlt(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm">Title<Input placeholder="Image title" className="any-pointer-coarse:h-11 any-pointer-coarse:text-base" value={title} onChange={event => setTitle(event.target.value)} /></label>
      <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit">Apply</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
