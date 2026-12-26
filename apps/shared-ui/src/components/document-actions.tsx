import { DocumentIcon, documentKinds, documentDownloadName } from "@/lib/document-kinds";
import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Ellipsis, FolderInput, FolderOpen, FolderPlus, Maximize2, PanelRight, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteDocument, renameDocument, revealDocument, type DocumentRecord } from "@/lib/documents";
import { documentName } from "@/lib/pdf-state";
import { canRecordLectures, copyRecording } from "@/lib/lecture";
import { isNativeHost, isTauri } from "@/lib/backend";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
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

export function DocumentActions({ doc, children, disabled, highlight, onOpen, alternateOpen, onMove, onNewFolder }: {
  doc: DocumentRecord; children: ReactNode; disabled: boolean; highlight?: string; onOpen: () => void;
  alternateOpen?: { label: string; run: () => void }; onMove?: () => void; onNewFolder?: () => void;
}) {
  const client = useQueryClient();
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  const mutation = useMutation({ mutationFn: () => deleteDocument({ id: doc.id }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: documentsKey }); setAction(null); } });
  return <>
    <FileRowActions name={documentName(doc.name)} disabled={disabled} highlight={highlight} items={(Item, Separator, context) => <>
      {context && <Item onClick={onOpen}><DocumentIcon kind={doc.kind} />Open</Item>}
      {alternateOpen && <Item onClick={alternateOpen.run}>{alternateOpen.label === "Open full screen" ? <Maximize2 /> : <PanelRight />}{alternateOpen.label}</Item>}
      {isTauri() && <Item disabled={!doc.available} onClick={() => {
        void revealDocument(doc.id).catch(error => toast.error(String(error instanceof Error ? error.message : error)));
      }}><FolderOpen />{IS_MAC ? "Show in Finder" : IS_WINDOWS ? "Show in File Explorer" : "Show in folder"}</Item>}
      {doc.kind === "recording" && canRecordLectures() && <Item onClick={() => copyRecording(doc)}><Copy />Copy</Item>}
      <Item onClick={() => setAction("rename")}><Pencil />Rename</Item>
      {onMove && <Item onClick={onMove}><FolderInput />Move to…</Item>}
      {onNewFolder && <Item onClick={onNewFolder}><FolderPlus />New folder</Item>}
      <Separator />
      <Item variant="destructive" onClick={() => { mutation.reset(); setAction("delete"); }}><Trash2 />Delete</Item>
    </>}>{children}</FileRowActions>
    {action === "rename" && <RenameDocumentDialog doc={doc} onClose={() => setAction(null)} />}
    <Dialog open={action === "delete"} onOpenChange={open => { if (!open && !mutation.isPending) setAction(null); }}><DialogContent showCloseButton={!mutation.isPending}>
      <form onSubmit={event => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }}>
        <DialogHeader><DialogTitle>Delete {documentKinds[doc.kind].subject}?</DialogTitle>
          <DialogDescription>“{doc.name}” will be removed from every device. This cannot be undone.</DialogDescription>
        </DialogHeader>
        {mutation.error && <p role="alert" className="py-2 text-sm text-destructive">{mutation.error.message}</p>}
        <DialogFooter><DialogClose render={<Button variant="outline" disabled={mutation.isPending}>Cancel</Button>} /><Button type="submit" variant="destructive" disabled={mutation.isPending}>{mutation.isPending ? "Deleting…" : doc.kind === "pdf" ? "Delete PDF" : "Delete document"}</Button></DialogFooter>
      </form>
    </DialogContent></Dialog>
  </>;
}
