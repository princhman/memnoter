import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

export function ProjectName({ name, open, onOpenChange, onRename, title = "Rename project" }: {
  name: string;
  title?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRename: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) { setValue(name); setError(""); }
  }, [open, name]);
  async function rename() {
    if (!value.trim() || pending) return;
    setPending(true);
    try {
      await onRename(value.trim());
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  }
  return <Dialog open={open} onOpenChange={next => { if (!pending) onOpenChange(next); }}>
    <DialogContent>
      <form onSubmit={event => { event.preventDefault(); void rename(); }}>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="grid gap-2 py-4">
          <Label htmlFor="latex-project-name">Name</Label>
          <Input autoFocus required disabled={pending} id="latex-project-name" value={value} onChange={event => setValue(event.target.value)} />
        </div>
        {error && <p role="alert" className="py-2 text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={pending} />}>Cancel</DialogClose>
          <Button type="submit" disabled={pending || !value.trim()}>Rename</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
