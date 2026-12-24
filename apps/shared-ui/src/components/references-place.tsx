import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookText, ChevronRight, Download, Folder, FolderInput, FolderPlus, FolderX, Globe, Library, Pencil, Plus, Quote as QuoteIcon, SquareArrowOutUpRight, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DocumentActions, FileRowActions } from "@/components/document-actions";
import { rowClass, rowFocus } from "@/components/file-row";
import { MiddleTruncate } from "@/components/middle-truncate";
import { NameDialog } from "@/components/name-dialog";
import { ReferenceDialog, type ReferenceDialogState } from "@/components/reference-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { openExternalLink } from "@/lib/backend";
import type { DocumentRecord } from "@/lib/documents";
import { documentName } from "@/lib/pdf-state";
import { appStore } from "@/lib/store";
import { useSelector } from "@tanstack/react-store";
import { createCitationFormatter } from "@/lib/references";
import { useDocuments } from "@/lib/use-documents";
import {
  createReferenceGroup, deleteQuote, deleteReference, deleteReferenceGroup, exportBibtex, moveReference, referencesKey,
  renameReferenceGroup, useReferences, type Quote, type Reference, type ReferenceGroup,
} from "@/lib/references/library";

const openPrefix = "references-open:";
function useFold(key: string, initially: boolean) {
  const [open, setOpen] = useState(() => {
    try {
      const stored = localStorage.getItem(openPrefix + key);
      return stored === null ? initially : stored === "true";
    } catch { return initially; }
  });
  return [open, (next: boolean) => {
    setOpen(next);
    try { localStorage.setItem(openPrefix + key, String(next)); } catch { /* Storage can be unavailable. */ }
  }] as const;
}

const Chevron = ({ open }: { open: boolean }) =>
  <ChevronRight className={`size-3 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />;

type Dialogs =
  | ReferenceDialogState
  | { kind: "newGroup" }
  | { kind: "renameGroup"; group: ReferenceGroup }
  | { kind: "move"; reference: Reference }
  | { kind: "delete"; reference: Reference }
  | { kind: "deleteQuote"; quote: Quote };

const report = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));

/**
 * A module's References row, in Files or on the References page: its groups,
 * the ungrouped references and, when they are kept here, its saved pages.
 */
export function ReferencesPlace({ moduleId, moduleName, onOpenPage }: {
  moduleId: string; moduleName: string; onOpenPage: (doc: DocumentRecord) => void;
}) {
  const client = useQueryClient();
  const { data: documents = [] } = useDocuments(undefined, true);
  const [open, setOpen] = useFold(moduleId, true);
  const { data, error } = useReferences(moduleId, true);
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const [name, setName] = useState("");
  const references = data?.references ?? [];
  const groups = data?.groups ?? [];
  const formatter = useMemo(() => createCitationFormatter((data?.references ?? []).map(reference => reference.csl)), [data]);
  const refresh = () => client.invalidateQueries({ queryKey: referencesKey(moduleId) });
  const change = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => { setDialog(null); },
    onSettled: refresh,
  });
  const run = (action: () => Promise<unknown>) => change.mutate(action, { onError: report });
  const openDialog = (next: Dialogs) => {
    change.reset();
    setName(next.kind === "renameGroup" ? next.group.name : "");
    setDialog(next);
  };
  const exportBib = (fileName: string, entries: Reference[]) => void exportBibtex(fileName, entries).catch(report);
  const add = (groupId: string | null) => openDialog({ kind: "add", groupId });
  const unassigned = references.filter(reference => !reference.group_id);
  const pagesHere = useSelector(appStore, state => state.savedPagesInReferences);
  const pages = pagesHere ? documents.filter(doc => doc.moduleId === moduleId && doc.kind === "webpage" && !doc.referenceId) : [];

  const row = (reference: Reference, indent: number) => {
    const title = reference.csl.title || "Untitled";
    const page = documents.find(doc => doc.id === reference.saved_page_file_id);
    return <li key={reference.id} style={{ paddingInlineStart: `min(${indent}px, 30%)` }}>
      <FileRowActions name={title} disabled={false} items={(Item, Separator) => <>
        {page && <Item onClick={() => onOpenPage(page)}><Globe />Open page copy</Item>}
        <Item onClick={() => openDialog({ kind: "edit", reference })}><Pencil />Edit</Item>
        {groups.length > 0 && <Item onClick={() => openDialog({ kind: "move", reference })}><FolderInput />Move to…</Item>}
        <Separator />
        <Item variant="destructive" onClick={() => openDialog({ kind: "delete", reference })}><Trash2 />Delete</Item>
      </>}>
        <button type="button" className={`${rowClass} flex-1 text-left ${rowFocus}`} onClick={() => openDialog({ kind: "edit", reference })}>
          <BookText className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
          <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground @max-[18rem]/file-row:sr-only">{formatter.label(reference.id)}</span>
        </button>
      </FileRowActions>
      {page && <div className="ps-6">
        <button type="button" className={`${rowClass} w-full text-left text-muted-foreground ${rowFocus}`} onClick={() => onOpenPage(page)}>
          <Globe className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Page copy</span>
        </button>
      </div>}
      <QuoteRows quotes={data?.quotes.filter(quote => quote.reference_id === reference.id) ?? []} title={title}
        onDelete={quote => openDialog({ kind: "deleteQuote", quote })} />
    </li>;
  };

  return <div data-references={moduleId}>
    <FileRowActions name={`References in ${moduleName}`} disabled={false} items={(Item) => <>
      <Item onClick={() => add(null)}><Plus />Add reference…</Item>
      <Item onClick={() => openDialog({ kind: "newGroup" })}><FolderPlus />New group…</Item>
      <Item disabled={!references.length} onClick={() => exportBib(`${moduleName} references`, references)}><Download />Export BibTeX…</Item>
    </>}>
      <button type="button" aria-expanded={open} className={`${rowClass} flex-1 select-none text-left ${rowFocus}`} onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        <Library className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">References</span>
      </button>
    </FileRowActions>
    {open && <>
      {error && <p role="alert" className="px-2 py-1.5 text-sm text-destructive">{error.message}</p>}
      <ul aria-label={`References in ${moduleName}`}>
        {groups.map(group => {
          const entries = references.filter(reference => reference.group_id === group.id);
          return <GroupRows key={group.id} group={group} onAdd={() => add(group.id)}
            onRename={() => openDialog({ kind: "renameGroup", group })}
            onExport={entries.length ? () => exportBib(`${moduleName} ${group.name}`, entries) : undefined}
            onDelete={() => run(() => deleteReferenceGroup(group.id))}>
            {entries.map(reference => row(reference, 52))}
          </GroupRows>;
        })}
        {unassigned.map(reference => row(reference, 36))}
        {pages.length > 0 && <SavedPageRows moduleId={moduleId} pages={pages} onOpenPage={onOpenPage} />}
      </ul>
      {data && !references.length && <div style={{ paddingInlineStart: "min(36px, 30%)" }}>
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => add(null)}><Plus />Add reference</Button>
      </div>}
    </>}

    {(dialog?.kind === "add" || dialog?.kind === "edit") && <ReferenceDialog moduleId={moduleId} state={dialog}
      onClose={() => setDialog(null)} onSaved={groupId => {
        setOpen(true);
        if (groupId) try { localStorage.removeItem(openPrefix + groupId); } catch { /* Storage can be unavailable. */ }
        void refresh();
      }} />}
    <NameDialog subject="group" open={dialog?.kind === "newGroup" || dialog?.kind === "renameGroup"} renaming={dialog?.kind === "renameGroup"}
      name={name} onNameChange={value => { if (change.isError) change.reset(); setName(value); }} onClose={() => setDialog(null)}
      pending={change.isPending} error={change.error?.message}
      onSave={() => {
        if (dialog?.kind === "newGroup") change.mutate(() => createReferenceGroup(moduleId, name), { onSuccess: () => setOpen(true) });
        else if (dialog?.kind === "renameGroup") change.mutate(() => renameReferenceGroup(dialog.group.id, name));
      }} />
    <Dialog open={dialog?.kind === "move"} onOpenChange={next => { if (!next && !change.isPending) setDialog(null); }}>
      <DialogContent onContextMenu={event => event.stopPropagation()}>
        <DialogHeader><DialogTitle>Move to…</DialogTitle></DialogHeader>
        {dialog?.kind === "move" && <div className="max-h-[50dvh] overflow-y-auto overscroll-contain">
          {[{ id: null, name: "No group" }, ...groups].map(group => <Button key={group.id ?? "none"} variant="ghost" className="w-full justify-start"
            disabled={change.isPending || group.id === dialog.reference.group_id}
            onClick={() => run(() => moveReference(dialog.reference.id, group.id))}>
            {group.id ? <Folder className="text-muted-foreground" /> : <Library className="text-muted-foreground" />}
            <MiddleTruncate text={group.name} />
          </Button>)}
        </div>}
        <DialogFooter><DialogClose render={<Button variant="outline" disabled={change.isPending}>Cancel</Button>} /></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={dialog?.kind === "delete"} onOpenChange={next => { if (!next && !change.isPending) setDialog(null); }}>
      <DialogContent showCloseButton={false} onContextMenu={event => event.stopPropagation()}>
        {dialog?.kind === "delete" && <DialogHeader>
          <DialogTitle className="leading-snug">Delete “{dialog.reference.csl.title || "Untitled"}”?</DialogTitle>
          <DialogDescription>This removes the reference, its quotes and its page copy from every device.</DialogDescription>
        </DialogHeader>}
        {change.error && <p role="alert" className="text-sm text-destructive">{change.error.message}</p>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={change.isPending}>Cancel</Button>} />
          <Button variant="destructive" disabled={change.isPending}
            onClick={() => { if (dialog?.kind === "delete") change.mutate(() => deleteReference(dialog.reference.id)); }}>Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={dialog?.kind === "deleteQuote"} onOpenChange={next => { if (!next && !change.isPending) setDialog(null); }}>
      <DialogContent showCloseButton={false} onContextMenu={event => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Delete quote?</DialogTitle>
          <DialogDescription>This removes the quote from every device. Notes that use it keep their text.</DialogDescription>
        </DialogHeader>
        {change.error && <p role="alert" className="text-sm text-destructive">{change.error.message}</p>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={change.isPending}>Cancel</Button>} />
          <Button variant="destructive" disabled={change.isPending}
            onClick={() => { if (dialog?.kind === "deleteQuote") change.mutate(() => deleteQuote(dialog.quote.id)); }}>Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

function SavedPageRows({ moduleId, pages, onOpenPage }: { moduleId: string; pages: DocumentRecord[]; onOpenPage: (doc: DocumentRecord) => void }) {
  const [open, setOpen] = useFold(`pages:${moduleId}`, true);
  return <li>
    <button type="button" aria-expanded={open} style={{ marginInlineStart: "min(16px, 30%)" }}
      className={`${rowClass} w-[calc(100%-min(16px,30%))] select-none text-left hover:bg-accent ${rowFocus}`} onClick={() => setOpen(!open)}>
      <Chevron open={open} />
      <Globe className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">Saved pages</span>
    </button>
    {open && <ul aria-label="Saved pages">
      {pages.map(page => <li key={page.id} style={{ paddingInlineStart: "min(52px, 30%)" }}>
        <DocumentActions doc={page} disabled={false} onOpen={() => onOpenPage(page)}>
          <button type="button" className={`${rowClass} flex-1 text-left ${rowFocus}`} onClick={() => onOpenPage(page)}>
            <Globe className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1"><MiddleTruncate text={documentName(page.name)} title={page.name} /></span>
          </button>
        </DocumentActions>
      </li>)}
    </ul>}
  </li>;
}

/** A reference's quotes, under it. Each opens the page at the quoted text. */
function QuoteRows({ quotes, title, onDelete }: { quotes: Quote[]; title: string; onDelete: (quote: Quote) => void }) {
  if (!quotes.length) return null;
  return <ul aria-label={`Quotes from ${title}`} className="ps-6">
    {quotes.map(quote => <li key={quote.id}>
      <FileRowActions name={`quote from ${title}`} disabled={false} items={(Item, Separator) => <>
        <Item onClick={() => openExternalLink(quote.url)}><SquareArrowOutUpRight />Open on the web</Item>
        <Separator />
        <Item variant="destructive" onClick={() => onDelete(quote)}><Trash2 />Delete</Item>
      </>}>
        <button type="button" title="Open on the web" className={`${rowClass} flex-1 items-start text-left text-muted-foreground ${rowFocus}`}
          onClick={() => openExternalLink(quote.url)}>
          <QuoteIcon className="mt-0.5 size-3.5 shrink-0" />
          <span className="line-clamp-2 min-w-0 flex-1 break-words">{quote.text}</span>
        </button>
      </FileRowActions>
    </li>)}
  </ul>;
}

function GroupRows({ group, onAdd, onRename, onExport, onDelete, children }: {
  group: ReferenceGroup; onAdd: () => void; onRename: () => void; onExport?: () => void; onDelete: () => void; children: ReactNode;
}) {
  const [open, setOpen] = useFold(group.id, true);
  return <li>
    <div style={{ marginInlineStart: "min(16px, 30%)" }}>
      <FileRowActions name={group.name} disabled={false} items={(Item, Separator) => <>
        <Item onClick={() => { setOpen(true); onAdd(); }}><Plus />Add reference…</Item>
        <Item onClick={onRename}><Pencil />Rename</Item>
        <Item disabled={!onExport} onClick={onExport}><Download />Export BibTeX…</Item>
        <Separator />
        <Item variant="destructive" onClick={onDelete}><FolderX />Delete group only</Item>
      </>}>
        <button type="button" aria-expanded={open} className={`${rowClass} flex-1 select-none text-left ${rowFocus}`} onClick={() => setOpen(!open)}>
          <Chevron open={open} />
          <Folder className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1"><MiddleTruncate text={group.name} /></span>
        </button>
      </FileRowActions>
    </div>
    {open && <ul aria-label={group.name}>{children}</ul>}
  </li>;
}
