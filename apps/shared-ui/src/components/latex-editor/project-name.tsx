import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
export function ProjectName({name,open,onOpenChange,onRename}:{name:string;open:boolean;onOpenChange:(open:boolean)=>void;onRename:(name:string)=>void}) {
  const [value,setValue] = useState(name);
  useEffect(() => { if(open) setValue(name); },[open,name]);
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent>
    <DialogHeader><DialogTitle>Rename project</DialogTitle></DialogHeader>
    <form onSubmit={event => { event.preventDefault(); if(value.trim()) { onRename(value.trim()); onOpenChange(false); } }}>
      <div className="grid gap-2"><Label htmlFor="latex-project-name">Name</Label><Input autoFocus id="latex-project-name" value={value} onChange={event=>setValue(event.target.value)} /></div>
      <DialogFooter className="mt-4"><DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose><Button type="submit" disabled={!value.trim()}>Rename</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
