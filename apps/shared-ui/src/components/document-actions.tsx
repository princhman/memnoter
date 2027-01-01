import { DocumentIcon, documentKinds, documentDownloadName } from "@/lib/document-kinds";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Ellipsis, FolderInput, FolderOpen, Maximize2, PanelRight, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteDocument, documentUses, forceDeleteDocument, renameDocument, revealDocument, revealDocumentLabel, type DocumentRecord, type DocumentUse } from "@/lib/documents";
import { documentName } from "@/lib/pdf-state";
import { canRecordLectures, copyRecording } from "@/lib/lecture";
import { isNativeHost, isTauri } from "@/lib/backend";
import { documentsKey } from "@/lib/use-documents";
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "./ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from "./ui/dialog";
import { NameDialog } from "./name-dialog";
import { Button } from "./ui/button";
export function RenameDocumentDialog({ doc, onClose }: { doc: DocumentRecord; onClose: () => void }) {
  const client = useQueryClient();
  const [original] = useState(() => documentName(doc.name));
  const [name, setName] = useState(original);
  const mutation = useMutation({
    mutationFn: (next: string) => renameDocument({ id: doc.id, name: next }),
    onSuccess: (_, next) => {
      client.setQueriesData<DocumentRecord[]>({
        queryKey: documentsKey,
        predicate: query => query.queryKey.length === 1 || query.queryKey[1] === doc.moduleId,
      }, records => records?.map(record => record.id === doc.id ? { ...record, name: next } : record));
      void client.invalidateQueries({ queryKey: documentsKey });
      onClose();
    },
  });
  return <NameDialog open renaming subject={documentKinds[doc.kind].subject} name={name}
    pending={mutation.isPending} error={mutation.error?.message} onClose={onClose}
    onNameChange={value => {
      if (mutation.isError) mutation.reset();
      setName(value);
    }}
    onSave={() => {
      // Only the stem is editable. A second suffix may belong to the name.
      if (name === original) return onClose();
      mutation.mutate(documentDownloadName(name.trim(), doc.kind));
    }} />;
}

function describeUse({ reason, questions }: DocumentUse) {
  if (reason === "questions") return questions.length === 1 ? `Question ${questions[0]} was cropped from it.` : `Questions ${questions.join(", ")} were cropped from it.`;
  if (reason === "history") return "Deleted or earlier versions of questions were cropped from it.";
  if (reason === "link") return "Its notes mention or link to it.";
  return "It can’t be fully read (incomplete, or saved by a newer version), so it may need this file.";
}

// Mounted only while open, so it always asks about the current notes.
function DeleteDocumentDialog({ doc, onClose }: { doc: DocumentRecord; onClose: () => void }) {
  const client = useQueryClient();
  const usage = useQuery({ queryKey: ["document-uses", doc.id], queryFn: () => documentUses(doc.id), staleTime: 0, gcTime: 0, retry: false });
  // If the check fails, plain Delete still refuses to remove a file in use.
  const uses = usage.data ?? [];
  const used = uses.length > 0;
  const mutation = useMutation({ mutationFn: () => (used ? forceDeleteDocument : deleteDocument)({ id: doc.id }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: documentsKey }); onClose(); } });
  const has = (reason: DocumentUse["reason"]) => uses.some(use => use.reason === reason);
  const busy = mutation.isPending || usage.isLoading;
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) onClose(); }}><DialogContent showCloseButton={!mutation.isPending}>
    <form onSubmit={event => { event.preventDefault(); if (!busy) mutation.mutate(); }}>
      <DialogHeader><DialogTitle>Delete {documentKinds[doc.kind].subject}?</DialogTitle>
        <DialogDescription>“{doc.name}” will be removed from every device. This cannot be undone.</DialogDescription>
      </DialogHeader>
      {used && <div className="space-y-2 py-2 text-sm [overflow-wrap:anywhere]">
        <p className="font-medium">It is still used here:</p>
        <ul className="max-h-40 space-y-1 overflow-y-auto">
          {uses.map((use, index) => <li key={index}><span className="font-medium">{use.moduleName}</span>: {describeUse(use)}</li>)}
        </ul>
        {(has("questions") || has("history")) && <p className="text-muted-foreground">Questions keep their pictures, but can no longer open the source page.</p>}
        {has("link") && <p className="text-muted-foreground">Links to it will stop working.</p>}
      </div>}
      {mutation.error && <p role="alert" className="py-2 text-sm text-destructive">{mutation.error.message}</p>}
      <DialogFooter><DialogClose render={<Button variant="outline" disabled={mutation.isPending}>Cancel</Button>} /><Button type="submit" variant="destructive" disabled={busy}>{mutation.isPending ? "Deleting…" : used ? "Delete anyway" : doc.kind === "pdf" ? "Delete PDF" : "Delete document"}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

type RowMenuItems = (
  Item: typeof ContextMenuItem | typeof DropdownMenuItem,
  Separator: typeof ContextMenuSeparator | typeof DropdownMenuSeparator,
  context: boolean,
) => ReactNode;

// The menu portal mounts its children on demand. Avoid building both sets of
// actions for every row each time the file browser opens.
function RowActions({ items, context = false }: { items: RowMenuItems; context?: boolean }) {
  return context ? items(ContextMenuItem, ContextMenuSeparator, true)
    : items(DropdownMenuItem, DropdownMenuSeparator, false);
}

export function FileRowActions({ name, children, disabled, highlight, folderDrop, items }: {
  name: string; children: ReactNode; disabled: boolean; highlight?: string; folderDrop?: boolean; items: RowMenuItems;
}) {
  const native = isNativeHost();
  const RowTrigger = native ? "div" : ContextMenuTrigger;
  return <ContextMenu disabled={disabled || native}>
    <RowTrigger data-file-hover-row data-file-folder-drop={folderDrop || undefined}
      className={`group/file-actions flex min-w-0 items-center rounded-md ${highlight ?? "data-[file-hovered]:bg-accent data-[file-hovered]:text-accent-foreground has-[:focus-visible]:bg-accent has-[:focus-visible]:text-accent-foreground has-[[aria-haspopup=menu][aria-expanded=true]]:bg-accent"}`}>
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={disabled}
          aria-label={`Actions for ${name}`}
          className="text-muted-foreground transition-none hover:bg-transparent pointer-fine:opacity-0 group-data-[file-hovered]/file-actions:opacity-100 group-has-[:focus-visible]/file-actions:opacity-100 aria-expanded:opacity-100 any-pointer-coarse:opacity-100" />}>
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end"><RowActions items={items} /></DropdownMenuContent>
      </DropdownMenu>
    </RowTrigger>
    <ContextMenuContent><RowActions items={items} context /></ContextMenuContent>
  </ContextMenu>;
}

export function DocumentActions({ doc, children, disabled, highlight, onOpen, alternateOpen, onMove }: {
  doc: DocumentRecord; children: ReactNode; disabled: boolean; highlight?: string; onOpen: () => void;
  alternateOpen?: { label: string; run: () => void }; onMove?: () => void;
}) {
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  return <>
    <FileRowActions name={documentName(doc.name)} disabled={disabled} highlight={highlight} items={(Item, Separator, context) => <>
      {/* Groups: opening, the file on disk, organising, then Delete. */}
      {(context || alternateOpen) && <>
        {context && <Item onClick={onOpen}><DocumentIcon kind={doc.kind} />Open</Item>}
        {alternateOpen && <Item onClick={alternateOpen.run}>{alternateOpen.label === "Open full screen" ? <Maximize2 /> : <PanelRight />}{alternateOpen.label}</Item>}
        <Separator />
      </>}
      {isTauri() && <>
        <Item disabled={!doc.available} onClick={() => {
          void revealDocument(doc.id).catch(error => toast.error(String(error instanceof Error ? error.message : error)));
        }}><FolderOpen />{revealDocumentLabel}</Item>
        {doc.kind === "recording" && canRecordLectures() && <Item onClick={() => copyRecording(doc)}><Copy />Copy</Item>}
        <Separator />
      </>}
      <Item onClick={() => setAction("rename")}><Pencil />Rename</Item>
      {onMove && <Item onClick={onMove}><FolderInput />Move to…</Item>}
      <Separator />
      <Item variant="destructive" onClick={() => setAction("delete")}><Trash2 />Delete</Item>
    </>}>{children}</FileRowActions>
    {action === "rename" && <RenameDocumentDialog doc={doc} onClose={() => setAction(null)} />}
    {action === "delete" && <DeleteDocumentDialog doc={doc} onClose={() => setAction(null)} />}
  </>;
}
