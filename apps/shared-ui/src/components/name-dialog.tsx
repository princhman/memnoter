import { useId } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Field, FieldError, FieldGroup } from "./ui/field";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function NameDialog({ subject, open, renaming, name, onNameChange, onClose, onSave, pending, error, placeholder }: {
  subject: string;
  open: boolean;
  renaming: boolean;
  name: string;
  onNameChange: (name: string) => void;
  onClose: () => void;
  onSave: () => void;
  pending: boolean;
  error?: string;
  placeholder?: string;
}) {
  const id = useId();
  return <Dialog open={open} onOpenChange={next => { if (!next && !pending) onClose(); }}><DialogContent showCloseButton={!pending}>
    <form onSubmit={event => {
      event.preventDefault();
      if (name.trim() && !pending) onSave();
    }}>
      <DialogHeader><DialogTitle>{renaming ? "Rename" : "New"} {subject}</DialogTitle></DialogHeader>
      <FieldGroup className="pb-2 pt-4">
        <Field data-invalid={!!error}>
          <Label htmlFor={id}>Name</Label>
          <Input id={id} value={name} onChange={event => onNameChange(event.target.value)} placeholder={placeholder} autoFocus disabled={pending}
            onFocus={event => { if (renaming) event.currentTarget.select(); }}
            aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} />
          <FieldError id={`${id}-error`}>{error}</FieldError>
        </Field>
      </FieldGroup>
      <DialogFooter><DialogClose render={<Button variant="outline" disabled={pending}>Cancel</Button>} /><Button type="submit" disabled={!name.trim() || pending}>
        {renaming ? (pending ? "Renaming…" : "Rename") : (pending ? "Creating…" : "Create")}
      </Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
