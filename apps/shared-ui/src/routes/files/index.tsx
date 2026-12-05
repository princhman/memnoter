import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createFileRoute, Link } from "@tanstack/react-router";
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type Modifier } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Ellipsis, FileText, Folder, FolderPlus } from "lucide-react";
import { documentsKey, useDocuments } from "@/lib/use-documents";
import { moveDocument, type DocumentRecord } from "@/lib/documents";
import { canMoveTo, fileFolderLayout, type FileFolder, type FileFolderItem, type FileFolderSource } from "@/lib/file-folders";
import { documentName } from "@/lib/pdf-state";
import { writeOperation } from "@/lib/write-lifecycle";
import { DocumentActions } from "@/components/document-actions";
import { FolderNameDialog } from "@/components/folder-name-dialog";
import { FILES_ACTIONS_ID } from "@/components/pdf-header-actions";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToolButton } from "@/components/ui/tool-button";
import { dropPdfs, pickPdfs } from "@/components/add-pdf";
import { call, isNativeHost, isTauri } from "@/lib/backend";

export const Route = createFileRoute("/files/")({
  validateSearch: (search: Record<string, unknown>): { module?: string } => typeof search.module === "string" ? { module: search.module } : {},
  component: Files,
});

const rowClass = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm";
const rowInteraction = "hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:outline-none";
const fileFoldersKey = [...documentsKey, "folders"];
const folderFoldPrefix = "file-folders-collapsed:";
const folderDropHighlight = "bg-primary/15";

function readCollapsedFolders() {
  const collapsed = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(folderFoldPrefix)) continue;
      const id = key.slice(folderFoldPrefix.length);
      if (localStorage.getItem(key) === "closed") collapsed.add(id);
    }
  } catch { /* Storage can be unavailable. */ }
  return collapsed;
}

const clearDropTarget: Modifier = ({ transform, activeNodeRect, windowRect }) => {
  if (!activeNodeRect || !windowRect) return transform;
  const offset = activeNodeRect.height + 6;
  const below = activeNodeRect.bottom + transform.y + offset <= windowRect.bottom;
  return { ...transform, y: transform.y + (below ? offset : -offset) };
};

function FolderLabel({ folder, open }: { folder: FileFolder; open: boolean }) {
  return <>
    <ChevronRight className={`size-3 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
    <Folder className="size-4 shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1 truncate">{folder.name}</span>
  </>;
}

function FileLabel({ doc, showModule }: { doc: DocumentRecord; showModule: boolean }) {
  return <>
    <FileText className="size-4 shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1 truncate">{documentName(doc.name)}</span>
    {showModule && doc.moduleName && <span className="max-w-[30%] truncate text-xs text-muted-foreground">{doc.moduleName}</span>}
    <span className="shrink-0 text-xs text-muted-foreground">{!doc.available ? "Downloading" : doc.pageCount === null ? "PDF" : `${doc.pageCount} pages`}</span>
  </>;
}

function FileDropTarget({ id, after }: { id: string; after: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `edge:${id}:${after}`, data: { kind: "edge", id, after } });
  return <div ref={setNodeRef} aria-hidden className={`pointer-events-none absolute inset-x-0 h-1/2 ${after ? "bottom-0" : "top-0"}`}>
    {isOver && <div data-file-drop-indicator className={`absolute inset-x-2 z-[1000] h-0.5 rounded-full bg-primary ${after ? "-bottom-px" : "-top-px"}`} />}
  </div>;
}

function FilesRootDrop({ enabled }: { enabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: "files-root", data: { kind: "root" }, disabled: !enabled });
  return <div ref={setNodeRef} aria-hidden={!enabled || undefined}
    data-file-folder-drop={isOver || undefined}
    className={`${rowClass} absolute inset-x-0 bottom-full text-muted-foreground ${enabled ? "" : "invisible"} ${isOver ? folderDropHighlight : ""}`}>
    <Folder className="size-4 shrink-0" />
    Files
  </div>;
}

function receivePdfs(event: DragEvent, moduleId?: string) {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  event.stopPropagation();
  dropPdfs(Array.from(event.dataTransfer.files), moduleId);
}

function FileRow({ doc, showModule, disabled, indent, onMove, onNewFolder }: {
  doc: DocumentRecord; showModule: boolean; disabled: boolean; indent: number;
  onMove?: () => void; onNewFolder?: () => void;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `document:${doc.id}`, disabled });
  return <li style={{ paddingInlineStart: indent }} onDrop={event => receivePdfs(event, doc.moduleId || undefined)}>
    <div ref={setNodeRef} className={`relative ${isDragging ? "opacity-40" : ""}`}>
      <DocumentActions doc={doc} onMove={onMove} onNewFolder={onNewFolder}>
        <Link to="/files/$documentId" params={{ documentId: doc.id }} draggable={false}
          onPointerDown={event => listeners?.onPointerDown?.(event)}
          className={`${rowClass} ${rowInteraction}`}>
          <FileLabel doc={doc} showModule={showModule} />
        </Link>
      </DocumentActions>
      <FileDropTarget id={doc.id} after={false} />
      <FileDropTarget id={doc.id} after />
    </div>
  </li>;
}

function FolderRow({ folder, open, indent, disabled, onOpen, onNew, onRename, onMove, onDelete, onDeleteContents, children }: {
  folder: FileFolder; open: boolean; indent: number; disabled: boolean;
  onOpen: (id: string, open: boolean) => void;
  onNew: () => void; onRename: () => void; onMove?: () => void;
  onDelete: () => void; onDeleteContents?: () => void; children: ReactNode;
}) {
  const { setNodeRef: setDragRef, listeners, isDragging } = useDraggable({ id: `folder:${folder.id}`, disabled });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `inside:${folder.id}`, data: { kind: "folder", id: folder.id } });
  useEffect(() => {
    if (!isOver || open) return;
    const timer = window.setTimeout(() => onOpen(folder.id, true), 2000);
    return () => window.clearTimeout(timer);
  }, [folder.id, isOver, open, onOpen]);

  const RowTrigger = isNativeHost() ? "div" : ContextMenuTrigger;
  const menuItems = (Item: typeof ContextMenuItem | typeof DropdownMenuItem) => <>
    <Item onClick={onNew}>New folder</Item>
    <Item onClick={onRename}>Rename</Item>
    {onMove && <Item onClick={onMove}>Move to…</Item>}
    <DropdownMenuSeparator />
    <Item variant="destructive" onClick={onDelete}>Delete folder only</Item>
    {onDeleteContents && <Item variant="destructive" onClick={onDeleteContents}>Delete with contents</Item>}
  </>;
  return <li>
    <div style={{ paddingInlineStart: indent }}>
      <ContextMenu disabled={disabled || isNativeHost()}>
        <RowTrigger ref={setDropRef} data-file-folder-drop={isOver || undefined} className={`flex items-center rounded-md ${isOver ? folderDropHighlight : ""}`}>
          <button ref={setDragRef} type="button" aria-expanded={open} onClick={() => onOpen(folder.id, !open)}
            onPointerDown={event => listeners?.onPointerDown?.(event)}
            className={`${rowClass} ${isOver ? "" : rowInteraction} flex-1 select-none text-left ${isDragging ? "opacity-40" : ""}`}>
            <FolderLabel folder={folder} open={open} />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={`Actions for ${folder.name}`} className="text-muted-foreground" />}><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max max-w-(--available-width)">
              {menuItems(DropdownMenuItem)}
            </DropdownMenuContent>
          </DropdownMenu>
        </RowTrigger>
        <ContextMenuContent>{menuItems(ContextMenuItem)}</ContextMenuContent>
      </ContextMenu>
    </div>
    {open && <ul aria-label={folder.name}>{children}</ul>}
  </li>;
}

function groupByParent<T>(items: T[], parentOf: (item: T) => string | null) {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const parent = parentOf(item);
    const group = groups.get(parent);
    if (group) group.push(item); else groups.set(parent, [item]);
  }
  return groups;
}

type FolderContents = { documentIds: string[]; subfolderIds: string[] };
type FolderDeletion = { kind: "deleteContents"; folder: FileFolder; contents: FolderContents };

type FolderDialog =
  | { kind: "create"; folderId: string | null }
  | { kind: "rename"; folder: FileFolder }
  | { kind: "move"; source: FileFolderSource }
  | FolderDeletion;

function Files() {
  const native = isNativeHost();
  const { module: moduleId } = Route.useSearch();
  const { data: allDocs = [], error, isPending: loadingDocs } = useDocuments();
  const docs = moduleId ? allDocs.filter(doc => doc.moduleId === moduleId) : allDocs;
  const { data: items = [], error: folderError, isPending: loadingFolders } = useQuery({
    queryKey: fileFoldersKey, queryFn: () => call<FileFolderItem[]>("file_folder_items"),
  });
  const { folders, locations } = fileFolderLayout(items, allDocs);
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const savedItems = new Map(items.map(item => [item.id, item]));
  const foldersByParent = groupByParent(folders, folder => folder.folderId);
  const fileParent = (id: string) => locations.get(id) ?? null;
  const docsByParent = groupByParent(docs, doc => fileParent(doc.id));
  const client = useQueryClient();
  const [dragged, setDragged] = useState<FileFolderSource>();
  const suppressDragClick = useRef(false);
  useEffect(() => {
    const onPointerDown = () => { suppressDragClick.current = false; };
    const onClick = (event: MouseEvent) => {
      if (!suppressDragClick.current || event.detail === 0) return;
      suppressDragClick.current = false;
      // dnd-kit stops propagation, which still allows an anchor's default action.
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onClick, true);
    };
  }, []);
  const [dialog, setDialog] = useState<FolderDialog | null>(null);
  const [name, setName] = useState("");
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setToolbar(document.getElementById(FILES_ACTIONS_ID)), []);

  const [collapsed, setCollapsed] = useState(readCollapsedFolders);
  const updateFold = useCallback((id: string, open: boolean) => {
    setCollapsed(previous => {
      if (previous.has(id) === !open) return previous;
      const next = new Set(previous);
      if (open) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const setFolderOpen = useCallback((id: string, open: boolean) => {
    updateFold(id, open);
    try { localStorage.setItem(folderFoldPrefix + id, open ? "open" : "closed"); } catch { /* Storage can be unavailable. */ }
  }, [updateFold]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      const { key } = event;
      if (key === null || key.startsWith(folderFoldPrefix)) {
        setCollapsed(readCollapsedFolders());
      }
    };
    window.addEventListener("storage", onStorage);
    setCollapsed(readCollapsedFolders());
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const folderMutation = useMutation({
    mutationFn: (item: FileFolderItem) => writeOperation(() => call<void>("save_file_folder_item", { item })),
    onMutate: async item => {
      await client.cancelQueries({ queryKey: fileFoldersKey });
      const previous = client.getQueryData<FileFolderItem[]>(fileFoldersKey);
      client.setQueryData<FileFolderItem[]>(fileFoldersKey, saved => [
        ...(saved ?? []).filter(entry => entry.id !== item.id), item,
      ]);
      return previous;
    },
    onError: (_error, _item, previous) => client.setQueryData(fileFoldersKey, previous),
    onSettled: () => client.invalidateQueries({ queryKey: fileFoldersKey }),
  });
  const reorderMutation = useMutation({
    mutationFn: ({ move }: { move: Parameters<typeof moveDocument>[0]; preview: DocumentRecord[] }) => writeOperation(() => moveDocument(move)),
    onMutate: ({ preview }) => {
      void client.cancelQueries({ queryKey: documentsKey, exact: true });
      const previous = client.getQueryData<DocumentRecord[]>(documentsKey);
      client.setQueryData(documentsKey, preview);
      return previous;
    },
    onError: (_error, _move, previous) => { if (previous) client.setQueryData(documentsKey, previous); },
    onSettled: () => client.invalidateQueries({ queryKey: documentsKey, exact: true }),
  });
  const deleteMutation = useMutation({
    mutationFn: ({ folder, contents }: FolderDeletion) => writeOperation(() =>
      call<FolderContents | null>("delete_file_folder_contents", { folderId: folder.id, expected: contents })),
    onSettled: () => client.invalidateQueries({ queryKey: documentsKey }),
  });
  const busy = folderMutation.isPending || reorderMutation.isPending || deleteMutation.isPending;
  const createDisabled = busy || loadingFolders || !!folderError;
  const openDialog = (next: FolderDialog) => {
    folderMutation.reset();
    deleteMutation.reset();
    setName(next.kind === "rename" ? next.folder.name : "");
    setDialog(next);
  };
  const createFolder = (folderId: string | null) => openDialog({ kind: "create", folderId });
  const move = (source: FileFolderSource, folderId: string | null, closeDialog = false) => {
    if (busy || !canMoveTo(source, folderId, byId)) return;
    const saved = savedItems.get(source.id);
    const item: FileFolderItem = source.kind === "folder" && saved?.kind === "folder"
      ? { ...saved, parent_id: folderId }
      : { kind: "placement", id: source.id, folder_id: folderId, sort_order: saved?.sort_order ?? 0 };
    if (source.kind === "folder" && item.kind !== "folder") return;
    folderMutation.mutate(item, { onSuccess: () => { if (closeDialog) setDialog(null); } });
    if (folderId !== null) setFolderOpen(folderId, true);
  };
  const reorder = (id: string, targetId: string, after: boolean) => {
    const siblings = docsByParent.get(fileParent(id)) ?? [];
    const source = siblings.findIndex(doc => doc.id === id);
    const target = siblings.findIndex(doc => doc.id === targetId);
    if (source < 0 || target < 0 || [source, source + 1].includes(target + Number(after))) return;

    // Move only the dragged row in the full order, preserving hidden rows' order.
    const moved = siblings[source];
    const remaining = allDocs.filter(doc => doc.id !== id);
    remaining.splice(remaining.findIndex(doc => doc.id === targetId) + Number(after), 0, moved);
    reorderMutation.mutate({ move: { id, targetId, after }, preview: remaining });
  };
  const folderMove = (folder: FileFolder) => {
    const source: FileFolderSource = { ...folder, kind: "folder" };
    return folder.folderId !== null || foldersByParent.get(null)?.some(root => root.id !== folder.id)
      ? () => openDialog({ kind: "move", source }) : undefined;
  };
  const confirmDeletion = (folder: FileFolder) => {
    const descendants = [folder];
    for (const current of descendants) {
      descendants.push(...(foldersByParent.get(current.id) ?? []));
    }
    const folderIds = new Set(descendants.map(({ id }) => id));
    const documentIds = allDocs.filter(doc => {
      const parent = fileParent(doc.id);
      return parent !== null && folderIds.has(parent);
    }).map(doc => doc.id);
    openDialog({
      kind: "deleteContents", folder,
      contents: { documentIds, subfolderIds: descendants.slice(1).map(({ id }) => id) },
    });
  };
  const itemRows = (parent: string | null, depth: number): ReactNode => {
    const indent = Math.min(depth, 8) * 16;
    return <>
      {foldersByParent.get(parent)?.map(folder => <FolderRow key={folder.id} folder={folder} indent={indent}
        open={!collapsed.has(folder.id)} onOpen={setFolderOpen} disabled={busy}
        onNew={() => createFolder(folder.id)}
        onRename={() => openDialog({ kind: "rename", folder })}
        onMove={folderMove(folder)}
        onDeleteContents={!native && !loadingDocs && !error
          ? () => confirmDeletion(folder) : undefined}
        onDelete={() => {
          const saved = savedItems.get(folder.id);
          if (saved?.kind === "folder") folderMutation.mutate({ ...saved, deleted: true });
        }}>
        {!collapsed.has(folder.id) && itemRows(folder.id, depth + 1)}
      </FolderRow>)}
      {docsByParent.get(parent)?.map(doc => <FileRow key={doc.id} doc={doc} showModule={!moduleId} disabled={busy}
        indent={indent + (folders.length ? 20 : 0)}
        onNewFolder={!native && !createDisabled ? () => createFolder(parent) : undefined}
        onMove={!busy && folders.length ? () => openDialog({ kind: "move", source: { kind: "document", id: doc.id, folderId: parent } }) : undefined} />)}
    </>;
  };
  const moving = dialog?.kind === "move" ? dialog.source : null;
  const deletion = dialog?.kind === "deleteContents" ? dialog : null;
  const pdfCount = deletion?.contents.documentIds.length ?? 0;
  const subfolderCount = deletion?.contents.subfolderIds.length ?? 0;
  const deleteError = deleteMutation.error ?? error ?? folderError;
  const destinations = (parent: string | null, depth: number): ReactNode => foldersByParent.get(parent)?.map(folder => {
    if (moving?.kind === "folder" && folder.id === moving.id) return null;
    return <div key={folder.id}>
      <Button variant="ghost" className="w-full justify-start" style={{ paddingInlineStart: 10 + Math.min(depth, 8) * 16 }}
        disabled={!moving || busy || !canMoveTo(moving, folder.id, byId)} onClick={() => { if (moving) move(moving, folder.id, true); }}>
        <Folder className="text-muted-foreground" /><span className="truncate">{folder.name}</span>
      </Button>
      {destinations(folder.id, depth + 1)}
    </div>;
  });
  const draggedDoc = dragged?.kind === "document" ? docs.find(doc => doc.id === dragged.id) : undefined;
  const draggedFolder = dragged?.kind === "folder" ? byId.get(dragged.id) : undefined;
  const problem = error ?? folderError ?? (!dialog ? folderMutation.error : null) ?? reorderMutation.error;

  const ListTrigger = native ? "div" : ContextMenuTrigger;
  return <ContextMenu disabled={native}>
    {toolbar && createPortal(<ToolButton label="New folder" disabled={createDisabled}
      onClick={() => createFolder(null)}><FolderPlus /></ToolButton>, toolbar)}
    <ListTrigger className="min-h-full select-auto" onDragOver={(event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }} onDrop={(event: DragEvent) => receivePdfs(event, moduleId)}>
    <div className="mx-auto grid w-full max-w-md grid-cols-1 gap-6 px-4 py-8">
      {problem && <p role="alert" className="text-center text-sm text-destructive">{problem.message}</p>}
      {!docs.length && !folders.length && <p className="text-center text-sm text-muted-foreground">Drop PDFs here{isTauri() && <>, or <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => pickPdfs(moduleId)}>choose files</button></>}.</p>}
      <DndContext sensors={sensors} collisionDetection={args => pointerWithin({
        ...args, droppableContainers: args.droppableContainers.filter(container => {
          const target = container.data.current;
          if (!dragged || !target) return false;
          if (target.kind === "root") return dragged.folderId !== null;
          if (typeof target.id !== "string") return false;
          if (target.kind === "folder") return canMoveTo(dragged, target.id, byId);
          return dragged.kind === "document" && target.id !== dragged.id && fileParent(target.id) === dragged.folderId;
        }),
      })}
        onDragStart={({ active }) => {
          suppressDragClick.current = true;
          const id = String(active.id);
          if (id.startsWith("folder:")) {
            const folder = byId.get(id.slice("folder:".length));
            if (folder) setDragged({ ...folder, kind: "folder" });
          } else {
            const docId = id.slice("document:".length);
            setDragged({ kind: "document", id: docId, folderId: fileParent(docId) });
          }
        }}
        onDragCancel={() => setDragged(undefined)}
        onDragEnd={({ over }) => {
          setDragged(undefined);
          const target = over?.data.current;
          if (!dragged || busy || !target) return;
          if (target.kind === "root") {
            move(dragged, null);
            return;
          }
          if (typeof target.id !== "string") return;
          if (target.kind === "folder") move(dragged, target.id);
          else if (target.kind === "edge" && typeof target.after === "boolean") reorder(dragged.id, target.id, target.after);
        }}>
        <div className="relative">
          <FilesRootDrop enabled={dragged !== undefined && dragged.folderId !== null} />
          <ul aria-label="Files" className="grid grid-cols-1">{itemRows(null, 0)}</ul>
        </div>
        {createPortal(<DragOverlay dropAnimation={null} modifiers={folders.length ? [clearDropTarget] : undefined}>{(draggedDoc || draggedFolder) && <div inert aria-hidden className={`${rowClass} floating-surface cursor-grabbing`}>
          {draggedFolder && <FolderLabel folder={draggedFolder} open={!collapsed.has(draggedFolder.id)} />}
          {draggedDoc && <FileLabel doc={draggedDoc} showModule={!moduleId} />}
        </div>}</DragOverlay>, document.body)}
      </DndContext>
    </div>
    </ListTrigger>
    <ContextMenuContent><ContextMenuItem disabled={createDisabled} onClick={() => createFolder(null)}>New folder</ContextMenuItem></ContextMenuContent>
    <FolderNameDialog open={dialog?.kind === "create" || dialog?.kind === "rename"} renaming={dialog?.kind === "rename"}
      name={name} onNameChange={setName} onClose={() => setDialog(null)} pending={folderMutation.isPending} error={folderMutation.error?.message}
      onSave={() => {
        if (dialog?.kind === "create") {
          const { folderId } = dialog;
          folderMutation.mutate({
            kind: "folder", id: `folder-${crypto.randomUUID()}`, name: name.trim(),
            parent_id: folderId, sort_order: 0, deleted: false,
          }, { onSuccess: () => {
            if (folderId !== null) setFolderOpen(folderId, true);
            setDialog(null);
          } });
        } else if (dialog?.kind === "rename") {
          const saved = savedItems.get(dialog.folder.id);
          if (saved?.kind === "folder") {
            folderMutation.mutate({ ...saved, name: name.trim() }, { onSuccess: () => setDialog(null) });
          }
        }
      }} />
    <Dialog open={!!moving} onOpenChange={open => { if (!open && !busy) setDialog(null); }}><DialogContent>
      <DialogHeader><DialogTitle>Move to folder</DialogTitle></DialogHeader>
      {moving && <div className="max-h-[50vh] overflow-auto">
        <Button variant="ghost" className="w-full justify-start" disabled={busy || moving.folderId === null} onClick={() => move(moving, null, true)}>
          <Folder className="text-muted-foreground" />Files
        </Button>
        {destinations(null, 1)}
      </div>}
      {moving && folderMutation.error && <p role="alert" className="text-sm text-destructive">{folderMutation.error.message}</p>}
      <DialogFooter><DialogClose render={<Button variant="outline" disabled={busy}>Cancel</Button>} /></DialogFooter>
    </DialogContent></Dialog>
    <Dialog open={!!deletion} onOpenChange={open => { if (!open && !busy) setDialog(null); }}><DialogContent showCloseButton={false}>
      {deletion && <DialogHeader>
        <DialogTitle>Delete “{deletion.folder.name}” and its contents?</DialogTitle>
        <DialogDescription>
          This removes {pdfCount} {pdfCount === 1 ? "PDF" : "PDFs"} and {subfolderCount} {subfolderCount === 1 ? "subfolder" : "subfolders"} from every device. This cannot be undone.
        </DialogDescription>
      </DialogHeader>}
      {deleteMutation.data && <p role="status" className="text-sm text-muted-foreground">Folder contents changed. Review the updated counts and confirm again.</p>}
      {deleteError && <p role="alert" className="whitespace-pre-line text-sm text-destructive">{deleteError.message}</p>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={busy}>Cancel</Button>} />
        <Button variant="destructive" disabled={busy || !deletion || !byId.has(deletion.folder.id) || loadingDocs || !!(error ?? folderError)}
          onClick={() => {
            if (deletion) deleteMutation.mutate(deletion, {
              onSuccess: contents => setDialog(contents ? { ...deletion, contents } : null),
            });
          }}>
          Delete folder and contents
        </Button>
      </DialogFooter>
    </DialogContent></Dialog>
  </ContextMenu>;
}
