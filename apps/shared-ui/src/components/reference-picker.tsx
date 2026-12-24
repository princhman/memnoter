import { useEffect, useMemo, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { citationLabel, formatCitation, listReferences, useCitationStyle, type CitationStyle, type ModuleReference } from "@/lib/reference-adapter";

/** Picks one or more of a module's references for a citation. */
export function ReferencePicker({ moduleId, onClose, onInsert, style: own }: { moduleId: string; onClose: () => void; onInsert: (picked: ModuleReference[]) => void; style?: CitationStyle }) {
  const fallback = useCitationStyle();
  const style = own ?? fallback;
  const [references, setReferences] = useState<ModuleReference[] | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => { let live = true; void listReferences(moduleId).then(list => { if (live) setReferences(list); }); return () => { live = false; }; }, [moduleId]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (references ?? []).filter(reference => !needle || [reference.citationKey, reference.csl.title, ...(reference.csl.author ?? []).map(name => name.family ?? name.literal)]
      .some(value => value?.toLowerCase().includes(needle)));
  }, [references, query]);
  const chosen = picked.map(id => references?.find(reference => reference.id === id)).filter((reference): reference is ModuleReference => !!reference);
  const toggle = (id: string) => setPicked(current => current.includes(id) ? current.filter(other => other !== id) : [...current, id]);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle>Insert citation</DialogTitle></DialogHeader>
      <Input autoFocus placeholder="Search references" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter" && (chosen.length || shown.length === 1)) onInsert(chosen.length ? chosen : shown); }} />
      <div className="max-h-72 overflow-y-auto -mx-1" role="listbox" aria-multiselectable aria-label="References">
        {references === null ? null : !references.length
          ? <p className="px-1 py-6 text-center text-sm text-muted-foreground">This module has no references yet.</p>
          : !shown.length ? <p className="px-1 py-6 text-center text-sm text-muted-foreground">No references match.</p>
          : shown.map(reference => {
            const on = picked.includes(reference.id);
            return <button key={reference.id} type="button" role="option" aria-selected={on} onClick={() => toggle(reference.id)}
              className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent">
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">{on && <Check className="size-4" />}</span>
              <span className="min-w-0">
                <span className="block truncate text-sm">{reference.csl.title ?? reference.citationKey}</span>
                <span className="block truncate text-xs text-muted-foreground">{citationLabel(reference.csl, style)}</span>
              </span>
            </button>;
          })}
      </div>
      <DialogFooter>
        <span className="mr-auto self-center text-sm text-muted-foreground">{chosen.length ? formatCitation(chosen.map(reference => reference.csl), style) : ""}</span>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button disabled={!chosen.length} onClick={() => onInsert(chosen)}>Insert</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
