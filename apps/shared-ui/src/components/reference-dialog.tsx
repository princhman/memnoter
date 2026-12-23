import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cslTypeLabels, cslYear, lookUpDoi, parseBibtex, type CslItem, type CslName } from "@/lib/references";
import { createReferences, updateReference, type NewReference, type Reference } from "@/lib/references/library";

const modes = [["doi", "DOI"], ["bibtex", "BibTeX"], ["manual", "By hand"]] as const;
type Mode = typeof modes[number][0];
const controlClass = "w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring md:text-sm dark:bg-muted"; // lint-allow: surface-outline (text field, as Input)

const textFields = ["title", "container-title", "publisher", "volume", "issue", "page", "DOI", "URL"] as const;
type TextField = typeof textFields[number];
type Draft = Record<TextField, string> & { type: string; authors: string; date: string; citationKey: string };

const authorLines = (names: CslName[] = []) => names.map(name => name.literal
  ?? [name.family, name.given].filter(Boolean).join(", ")).join("\n");
const parseAuthors = (value: string): CslName[] => value.split("\n").map(line => line.trim()).filter(Boolean).map(line => {
  const [family, ...given] = line.split(",");
  return given.length ? { family: family.trim(), given: given.join(",").trim() } : { literal: line };
});
const dateValue = (csl: CslItem) => {
  const parts = csl.issued?.["date-parts"]?.[0];
  return parts ? parts.map((part, index) => index ? String(part).padStart(2, "0") : String(part)).join("-") : cslYear(csl) ?? "";
};

const draftOf = (reference?: Reference): Draft => {
  const csl: CslItem = reference?.csl ?? { type: "article-journal" };
  return {
    ...Object.fromEntries(textFields.map(field => [field, String(csl[field] ?? "")])) as Record<TextField, string>,
    type: String(csl.type ?? "document"), authors: authorLines(csl.author), date: dateValue(csl),
    citationKey: reference?.citation_key ?? "",
  };
};

/** Applies the form to a CSL item, leaving fields it doesn't show alone. */
function applyDraft(original: CslItem, draft: Draft, before: Draft): CslItem {
  const csl: CslItem = { ...original, type: draft.type };
  const set = (field: string, value: unknown) => { if (value) csl[field] = value; else delete csl[field]; };
  for (const field of textFields) if (draft[field] !== before[field] || !(field in original)) set(field, draft[field].trim());
  if (draft.authors !== before.authors) set("author", draft.authors.trim() ? parseAuthors(draft.authors) : undefined);
  if (draft.date !== before.date) {
    const date = draft.date.trim();
    set("issued", !date ? undefined : /^\d{4}(-\d\d?){0,2}$/.test(date)
      ? { "date-parts": [date.split("-").map(Number)] } : { literal: date });
  }
  return csl;
}

export type ReferenceDialogState = { kind: "add"; groupId: string | null } | { kind: "edit"; reference: Reference };

export function ReferenceDialog({ moduleId, state, onClose, onSaved }: {
  moduleId: string;
  state: ReferenceDialogState;
  onClose: () => void;
  onSaved: (groupId: string | null) => void;
}) {
  const id = useId();
  const editing = state.kind === "edit" ? state.reference : undefined;
  const groupId = state.kind === "edit" ? state.reference.group_id : state.groupId;
  const [mode, setMode] = useState<Mode>(editing ? "manual" : "doi");
  const [pasted, setPasted] = useState({ doi: "", bibtex: "" });
  const [before] = useState(() => draftOf(editing));
  const [draft, setDraft] = useState(before);
  const save = useMutation({
    mutationFn: async () => {
      if (editing) {
        const key = draft.citationKey.trim();
        await updateReference(editing.id, applyDraft(editing.csl, draft, before), key && key !== editing.citation_key ? key : undefined);
        return;
      }
      const entries: NewReference[] = mode === "doi" ? [{ csl: await lookUpDoi(pasted.doi) }]
        : mode === "bibtex" ? parseBibtex(pasted.bibtex)
        : [{ csl: applyDraft({}, draft, before), citationKey: draft.citationKey.trim() || undefined }];
      await createReferences(moduleId, groupId, entries);
    },
    onSuccess: () => { onSaved(groupId); onClose(); },
  });
  const ready = mode === "manual" ? !!draft.title.trim() : !!pasted[mode].trim();
  const edit = (change: Partial<Draft>) => { save.reset(); setDraft(value => ({ ...value, ...change })); };
  const input = (field: keyof Draft, label: string, placeholder?: string) => <Field>
    <Label htmlFor={`${id}-${field}`}>{label}</Label>
    <Input id={`${id}-${field}`} value={draft[field]} placeholder={placeholder} disabled={save.isPending}
      onChange={event => edit({ [field]: event.target.value })} />
  </Field>;
  const containerLabel = draft.type === "chapter" ? "Book title" : draft.type === "paper-conference" ? "Proceedings"
    : draft.type === "webpage" ? "Website" : draft.type.startsWith("article") ? "Journal" : "Series or collection";

  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
    <DialogContent className="sm:max-w-md" onContextMenu={event => event.stopPropagation()} onDrop={event => event.stopPropagation()}>
      <form noValidate onSubmit={event => {
        event.preventDefault();
        if (ready && !save.isPending) save.mutate();
      }}>
        <DialogHeader><DialogTitle>{editing ? "Edit reference" : "Add reference"}</DialogTitle></DialogHeader>
        {!editing && <div role="group" aria-label="Add from" className="flex gap-1 pt-3">
          {modes.map(([value, label]) => <Button key={value} type="button" size="sm" variant={mode === value ? "pressed" : "ghost"}
            aria-pressed={mode === value} disabled={save.isPending} onClick={() => { save.reset(); setMode(value); }}>{label}</Button>)}
        </div>}
        <FieldGroup className="max-h-[60dvh] gap-3 overflow-y-auto pl-0.5 pr-2 pb-2 pt-4">
          {mode === "doi" && <Field>
            <Label htmlFor={`${id}-doi`}>DOI</Label>
            <Input id={`${id}-doi`} autoFocus value={pasted.doi} disabled={save.isPending} placeholder="10.1038/nature14539"
              onChange={event => { save.reset(); setPasted({ ...pasted, doi: event.target.value }); }} />
          </Field>}
          {mode === "bibtex" && <Field>
            <Label htmlFor={`${id}-bibtex`}>BibTeX</Label>
            <textarea id={`${id}-bibtex`} autoFocus rows={10} spellCheck={false} value={pasted.bibtex} disabled={save.isPending}
              placeholder={"@article{smith2024,\n  title = {…},\n}"} className={`${controlClass} font-mono md:text-xs`}
              onChange={event => { save.reset(); setPasted({ ...pasted, bibtex: event.target.value }); }} />
          </Field>}
          {mode === "manual" && <>
            <Field>
              <Label htmlFor={`${id}-type`}>Type</Label>
              <select id={`${id}-type`} value={draft.type} disabled={save.isPending} className="form-menu-select min-h-8 w-full rounded-lg bg-muted px-2.5 py-1 text-sm"
                onChange={event => edit({ type: event.target.value })}>
                {!(draft.type in cslTypeLabels) && <option value={draft.type}>{draft.type}</option>}
                {Object.entries(cslTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            {input("title", "Title")}
            <Field>
              <Label htmlFor={`${id}-authors`}>Authors</Label>
              <textarea id={`${id}-authors`} rows={3} value={draft.authors} disabled={save.isPending} className={controlClass}
                placeholder={"Family, Given\nOne per line"} onChange={event => edit({ authors: event.target.value })} />
            </Field>
            {input("date", "Date", "2024 or 2024-03-05")}
            {input("container-title", containerLabel)}
            {input("publisher", "Publisher")}
            <div className="grid grid-cols-3 gap-2">{input("volume", "Volume")}{input("issue", "Issue")}{input("page", "Pages")}</div>
            {input("DOI", "DOI")}
            {input("URL", "URL")}
            {input("citationKey", "Citation key", "Made from author and year")}
          </>}
        </FieldGroup>
        {save.error && <FieldError className="pb-2">{save.error.message}</FieldError>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={save.isPending}>Cancel</Button>} />
          <Button type="submit" disabled={!ready || save.isPending}>
            {editing ? (save.isPending ? "Saving…" : "Save") : (save.isPending ? "Adding…" : "Add")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
