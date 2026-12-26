import { memo, useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DndContext, DragOverlay, MeasuringStrategy, PointerSensor, pointerWithin, useDndContext, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, CloudDownload, Folder, FolderInput, FolderPlus, FolderX, Pencil, Trash2, Upload } from "lucide-react";
import { documentsKey, useDocumentOwnershipMoves, useDocuments } from "@/lib/use-documents";
import { moveDocument, type DocumentRecord } from "@/lib/documents";
import { canMoveTo, fileFolderLayout, type FileFolder, type FileFolderItem, type FileFolderSource } from "@/lib/file-folders";
import { useModules } from "@/lib/modules";
import { documentName } from "@/lib/pdf-state";
import { preparePdf } from "@/lib/pdf-open";
import { DocumentIcon, documentLabel, prepareViewer } from "@/lib/document-kinds";
import { writeOperation } from "@/lib/write-lifecycle";
import { DocumentActions, FileRowActions } from "@/components/document-actions";
import { FileCreateMenuItems } from "@/components/file-create-menu";
import { MiddleTruncate } from "./middle-truncate";
import { rowClass, rowFocus } from "./file-row";
import { ReferencesPlace } from "./references-place";
import { useReferences } from "@/lib/references/library";
import { useSelector } from "@tanstack/react-store";
import { appStore } from "@/lib/store";
import { NameDialog } from "@/components/name-dialog";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { ToolButton } from "@/components/ui/tool-button";
import { addFilesLabel, receiveDocumentDrop, pickPdfs } from "@/components/add-pdf";
import { call, isNativeHost, isTauri } from "@/lib/backend";

const rowInteraction = `hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground ${rowFocus}`;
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

function FolderLabel({ folder, open }: { folder: FileFolder; open: boolean }) {
  return <>
    <ChevronRight className={`size-3 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
    <Folder className="size-4 shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1"><MiddleTruncate text={folder.name} /></span>
  </>;
}

function FileLabel({ doc }: { doc: DocumentRecord }) {
  return <>
    <DocumentIcon kind={doc.kind} className="size-4 shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1"><MiddleTruncate text={documentName(doc.name)} title={doc.name} /></span>
    <span className={doc.available && doc.kind === "pdf" ? "sr-only" : "shrink-0 text-xs text-muted-foreground @max-[18rem]/file-row:sr-only"}>{documentLabel(doc)}</span>
    {!doc.available && <span className="hidden shrink-0 text-muted-foreground @max-[18rem]/file-row:block" title={documentLabel(doc)}><CloudDownload aria-hidden className="size-4" /></span>}
  </>;
}

function FileDropTarget({ id, after }: { id: string; after: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `edge:${id}:${after}`, data: { kind: "edge", id, after } });
  return <div ref={setNodeRef} aria-hidden className={`pointer-events-none absolute inset-x-0 h-1/2 ${after ? "bottom-0" : "top-0"}`}>
    {isOver && <div data-file-drop-indicator className={`absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary ${after ? "-bottom-px" : "-top-px"}`} />}
  </div>;
}

function FileRootDropTarget({ scope, enabled, position = "after", tall = false }: {
  scope: string | null; enabled: boolean; position?: "header" | "after"; tall?: boolean;
}) {
  const { setNodeRef } = useDroppable({
    id: `root:${JSON.stringify(scope)}:${position}`, data: { kind: "root", scope, position }, disabled: !enabled,
  });
  if (!enabled) return null;
  const area = position === "header" ? "inset-0" : `inset-x-0 top-full ${tall ? "h-9" : "h-5"}`;
  return <div ref={setNodeRef} aria-hidden className={`pointer-events-none absolute ${area}`} />;
}

function UnassignedTopDropTarget({ enabled }: { enabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({
    id: "root:unassigned-top", data: { kind: "root", scope: null, position: "header", surface: "unassigned-top" }, disabled: !enabled,
  });
  return <div aria-hidden className="pointer-events-none sticky top-0 z-20 h-0">
    <div ref={setNodeRef} className="absolute inset-x-0 top-0 h-8">
      {isOver && <div className="mx-auto flex h-full max-w-md items-center bg-background px-6">
        <div data-file-drop-indicator className="h-0.5 w-full rounded-full bg-primary" />
      </div>}
    </div>
  </div>;
}

function FileRootIndicator({ scope, position, indent = 0 }: {
  scope: string | null; position: "first-folder" | "first-pdf" | "last-pdf"; indent?: number;
}) {
  const { active, over } = useDndContext();
  const target = over?.data.current;
  if (target?.kind !== "root" || target.scope !== scope || target.surface === "unassigned-top") return null;
  const folder = active?.data.current?.kind === "folder";
  const location = target.position === "header"
    ? (folder ? "first-folder" : "first-pdf")
    : (folder ? "first-pdf" : "last-pdf");
  if (position !== location) return null;
  return <li aria-hidden className="relative list-none"><div data-file-drop-indicator
    className="pointer-events-none absolute end-2 -top-px z-10 h-0.5 rounded-full bg-primary" style={{ insetInlineStart: `calc(min(${indent}px, 30%) + 8px)` }} /></li>;
}

type OpenFile = (doc: DocumentRecord) => void;

type FileRowProps = {
  doc: DocumentRecord; disabled: boolean; indent: number;
  selected: boolean; active: boolean; dragging: boolean; onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
  onOpen: OpenFile; alternateOpen?: FileBrowserProps["alternateOpen"];
  onMove?: () => void; onNewFolder?: () => void;
};
type DragRowBindings = Pick<ReturnType<typeof useDraggable>, "setNodeRef" | "listeners">;

function FileRow(props: FileRowProps) {
  const { doc, disabled } = props;
  const { setNodeRef, listeners } = useDraggable({ id: `document:${doc.id}`, data: { id: doc.id, kind: "document" }, disabled });
  return <FileRowView {...props} setNodeRef={setNodeRef} listeners={listeners} />;
}

const FileRowView = memo(function FileRowView({
  doc, disabled, indent, selected, active, dragging, onSelect, onOpen, alternateOpen, onMove, onNewFolder, setNodeRef, listeners,
}: FileRowProps & DragRowBindings) {
  return <li style={{ paddingInlineStart: `min(${indent}px, 30%)` }} onDrop={event => receiveDocumentDrop(event, doc.moduleId)}>
    <div className={`relative ${dragging ? "opacity-40" : ""}`}>
      <DocumentActions doc={doc} disabled={disabled} highlight={active ? "bg-primary/25" : selected ? folderDropHighlight : undefined} onOpen={() => onOpen(doc)}
        alternateOpen={alternateOpen && doc.kind !== "webpage" ? { label: alternateOpen.label, run: () => alternateOpen.run(doc) } : undefined}
        onMove={onMove} onNewFolder={onNewFolder}>
        <button ref={setNodeRef} type="button" draggable={false} aria-current={active || undefined} data-file-selected={selected || undefined}
          className={`${rowClass} flex-1 select-none text-left ${rowFocus}`}
          onPointerEnter={() => { if (!isNativeHost()) prepareViewer(doc.kind); }}
          onFocus={() => { if (!isNativeHost()) prepareViewer(doc.kind); }}
          onPointerDown={event => {
            listeners?.onPointerDown?.(event);
            if (event.button === 0 && event.isPrimary && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
                doc.available && doc.kind === "pdf" && !isNativeHost()) preparePdf(doc);
          }} onClick={event => {
            onSelect(event);
            if (!event.defaultPrevented) onOpen(doc);
          }}><FileLabel doc={doc} /></button>
      </DocumentActions>
      <FileDropTarget id={doc.id} after={false} />
      <FileDropTarget id={doc.id} after />
    </div>
  </li>;
});

type FolderRowProps = {
  folder: FileFolder; scope?: string | null; open: boolean; indent: number; disabled: boolean; draggingFolder: boolean;
  onOpen: (id: string, open: boolean) => void;
  onNew?: () => void; onRename: () => void; onMove?: () => void;
  onDelete: () => void; onDeleteContents?: () => void; children: ReactNode;
};

function FolderRow(props: FolderRowProps) {
  const { folder, scope, open, disabled, onOpen } = props;
  const rowId = JSON.stringify([scope, folder.id]);
  const { setNodeRef: setDragRef, listeners, isDragging } = useDraggable({ id: `folder:${rowId}`, data: { id: folder.id, kind: "folder", scope }, disabled });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `inside:${rowId}`, data: { kind: "folder", id: folder.id, scope } });
  const before = useDroppable({ id: `folder-before:${rowId}`, data: { kind: "folder-edge", id: folder.id, scope, after: false } });
  const after = useDroppable({ id: `folder-after:${rowId}`, data: { kind: "folder-edge", id: folder.id, scope, after: true } });
  useEffect(() => {
    if (!isOver || open) return;
    const timer = window.setTimeout(() => onOpen(folder.id, true), 2000);
    return () => window.clearTimeout(timer);
  }, [folder.id, isOver, open, onOpen]);

  return <FolderRowView {...props} setNodeRef={setDragRef} listeners={listeners} isDragging={isDragging}
    setDropRef={setDropRef} isOver={isOver} setBeforeRef={before.setNodeRef} setAfterRef={after.setNodeRef}
    overBefore={before.isOver} overAfter={after.isOver} />;
}

const FolderRowView = memo(function FolderRowView({
  folder, open, indent, disabled, draggingFolder, onOpen, onNew, onRename, onMove, onDelete, onDeleteContents, children,
  setNodeRef, listeners, isDragging, setDropRef, isOver, setBeforeRef, setAfterRef, overBefore, overAfter,
}: FolderRowProps & DragRowBindings & {
  isDragging: boolean; isOver: boolean; overBefore: boolean; overAfter: boolean;
  setDropRef: DragRowBindings["setNodeRef"]; setBeforeRef: DragRowBindings["setNodeRef"]; setAfterRef: DragRowBindings["setNodeRef"];
}) {
  const menuItems = (Item: typeof ContextMenuItem | typeof DropdownMenuItem, Separator: typeof ContextMenuSeparator | typeof DropdownMenuSeparator) => <>
    {onNew && <Item onClick={onNew}><FolderPlus />New folder</Item>}
    <Item onClick={onRename}><Pencil />Rename</Item>
    {onMove && <Item onClick={onMove}><FolderInput />Move to…</Item>}
    <Separator />
    <Item variant="destructive" onClick={onDelete}><FolderX />Delete folder only</Item>
    {onDeleteContents && <Item variant="destructive" onClick={onDeleteContents}><Trash2 />Delete with contents</Item>}
  </>;
  return <li className="relative">
    <div className="relative" style={{ marginInlineStart: `min(${indent}px, 30%)` }}>
      <FileRowActions name={folder.name} disabled={disabled} items={menuItems} folderDrop={isOver} highlight={isOver ? folderDropHighlight : undefined}>
        <button ref={setNodeRef} type="button" aria-expanded={open} onClick={() => onOpen(folder.id, !open)}
          onPointerDown={event => listeners?.onPointerDown?.(event)}
          className={`${rowClass} flex-1 select-none text-left ${rowFocus} ${isDragging ? "opacity-40" : ""}`}>
          <FolderLabel folder={folder} open={open} />
        </button>
      </FileRowActions>
      <div ref={setDropRef} aria-hidden className={`pointer-events-none absolute inset-x-0 ${draggingFolder ? "inset-y-1/4" : "inset-y-0"}`} />
      <div ref={setBeforeRef} aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-1/4" />
      <div ref={setAfterRef} aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-1/4" />
    </div>
    {open && <ul aria-label={folder.name}>{children}</ul>}
    {(overBefore || overAfter) && <div aria-hidden data-file-drop-indicator
      className={`pointer-events-none absolute end-2 z-10 h-0.5 rounded-full bg-primary ${overAfter ? "-bottom-px" : "-top-px"}`}
      style={{ insetInlineStart: `calc(min(${indent}px, 30%) + 8px)` }} />}
  </li>;
});

function groupByParent<T>(items: T[], parentOf: (item: T) => string | null) {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const parent = parentOf(item);
    const group = groups.get(parent);
    if (group) group.push(item); else groups.set(parent, [item]);
  }
  return groups;
}

type DocumentOrderMove = Parameters<typeof moveDocument>[0];
type DocumentMove = {
  placements: FileFolderItem[];
  orderMoves: DocumentOrderMove[];
  preview: DocumentRecord[];
  ownership?: {
    ids: string[];
    target: { moduleId: string | null; folderId: string | null; anchor?: string; after: boolean };
  };
};

type FolderContents = { documentIds: string[]; subfolderIds: string[] };
type FolderDeletion = { kind: "deleteContents"; folder: FileFolder; contents: FolderContents };

type FolderDialog =
  | { kind: "create"; folderId: string | null; moduleId?: string }
  | { kind: "rename"; folder: FileFolder }
  | { kind: "move"; sources: FileFolderSource[]; scope?: string | null }
  | FolderDeletion;

type FileBrowserProps = {
  moduleId?: string;
  onOpen: OpenFile;
  onUnassigned?: () => void;
  alternateOpen?: { label: string; run: OpenFile };
  activeDocumentId?: string;
  /** A file that is already on screen. */
  excludeDocumentId?: string;
  renderModuleHeading?: (moduleId: string, title: string, className: string) => ReactNode;
  renderActions?: (newFolderButton: ReactNode) => ReactNode;
  listClassName?: string;
  compact?: boolean;
  canCreate?: boolean;
  /** Give each module its References row, when the setting is on. */
  references?: boolean;
};

export function FileBrowser({
  moduleId, onOpen, onUnassigned, alternateOpen, activeDocumentId, renderModuleHeading, renderActions,
  listClassName, compact = false, canCreate = true, references = false, excludeDocumentId,
}: FileBrowserProps) {
  const referencesEnabled = useSelector(appStore, state => state.references);
  const savedPagesInReferences = useSelector(appStore, state => state.savedPagesInReferences);
  const showReferences = references && referencesEnabled;
  // Saved pages listed under References leave the Files view.
  const hidePages = showReferences && savedPagesInReferences;
  const { data: library } = useReferences(moduleId ?? "", showReferences && !!moduleId);
  const native = isNativeHost();
  const canChangeOwner = useDocumentOwnershipMoves();
  const { data: allDocs = [], error, isPending: loadingDocs } = useDocuments();
  const { data: modules = [] } = useModules();
  // Across all modules the References rows are content; in one, its references.
  const hasReferences = showReferences && (moduleId ? !!library?.references.length : modules.length > 0);
  const listed = allDocs.filter(doc => doc.id !== excludeDocumentId && !(hidePages && doc.kind === "webpage" && doc.moduleId));
  const docs = moduleId ? listed.filter(doc => doc.moduleId === moduleId) : listed;
  const { data: items = [], error: folderError, isPending: loadingFolders } = useQuery({
    queryKey: fileFoldersKey, queryFn: () => call<FileFolderItem[]>("file_folder_items"),
  });
  const { folders, locations } = fileFolderLayout(items, allDocs);
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const savedItems = new Map(items.map(item => [item.id, item]));
  const foldersByParent = groupByParent(folders, folder => folder.folderId);
  const fileParent = (id: string) => locations.get(id) ?? null;
  const docsByParent = groupByParent(docs, doc => fileParent(doc.id));
  const docsById = new Map(docs.map(doc => [doc.id, doc]));
  const docsByModule = groupByParent(docs, doc => doc.moduleId);
  const folderModules = new Map<string, Set<string | null>>();
  const addFolderScope = (parent: string | null, scope: string | null) => {
    for (let id = parent; id !== null; id = byId.get(id)?.folderId ?? null) {
      const scopes = folderModules.get(id) ?? new Set<string | null>();
      if (scopes.has(scope)) break;
      scopes.add(scope);
      folderModules.set(id, scopes);
    }
  };
  // Keep the path to each PDF and each owned folder visible in its module.
  for (const doc of allDocs) addFolderScope(fileParent(doc.id), doc.moduleId);
  const moduleScopes = new Set(docsByModule.keys());
  for (const folder of folders) {
    if (!folder.moduleId || (modules.length && !modules.some(module => module.id === folder.moduleId))) continue;
    addFolderScope(folder.id, folder.moduleId);
    moduleScopes.add(folder.moduleId);
  }
  if (!moduleId) {
    for (const folder of foldersByParent.get(null) ?? []) {
      if (!folder.moduleId && !folderModules.has(folder.id)) {
        addFolderScope(folder.id, null);
        moduleScopes.add(null);
      }
    }
  }
  // Every module has a References row, so it is listed even without files.
  if (showReferences && !moduleId) for (const module of modules) moduleScopes.add(module.id);
  const visibleScopes = modules.map(module => module.id).filter(id => moduleScopes.has(id));
  const orderedScopes: (string | null)[] = [
    ...(moduleScopes.has(null) ? [null] : []),
    ...visibleScopes, ...[...moduleScopes].filter(scope => scope !== null && !visibleScopes.includes(scope)),
  ];
  const emptyFolderScope = (parent: string | null) =>
    parent === null ? undefined : folderModules.get(parent)?.values().next().value;
  const visibleFolders = (parent: string | null, scope?: string | null) =>
    (foldersByParent.get(parent) ?? []).filter(folder => {
      const scopes = folderModules.get(folder.id);
      if (scopes) return scope !== undefined && scopes.has(scope);
      // Render each empty folder once in the first section showing its parent.
      if (parent === null) return scope === undefined;
      const firstScope = emptyFolderScope(parent);
      return firstScope === undefined || scope === firstScope;
    });
  const filesIn = (parent: string | null, scope?: string | null) =>
    (docsByParent.get(parent) ?? []).filter(doc => doc.moduleId === scope);
  const client = useQueryClient();
  const hoverBoundary = useRef<HTMLDivElement>(null);
  const hoveredRow = useRef<HTMLElement | null>(null);
  const draggingPointer = useRef(false);
  const clearRowHover = useCallback(() => {
    // Clear every row: React may reuse a DOM node while its file changes after a drop.
    hoverBoundary.current?.querySelectorAll("[data-file-hovered]").forEach(row => row.removeAttribute("data-file-hovered"));
    hoveredRow.current?.removeAttribute("data-file-hovered");
    hoveredRow.current = null;
  }, []);
  useEffect(() => {
    const updateHover = (event: PointerEvent) => {
      if (event.pointerType === "touch" || draggingPointer.current) {
        clearRowHover();
        return;
      }
      // Pointer capture during a drag keeps event.target on the picked-up row.
      const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-file-hover-row]");
      const next = row && hoverBoundary.current?.contains(row) ? row : null;
      if (next === hoveredRow.current) return;
      clearRowHover();
      next?.setAttribute("data-file-hovered", "");
      hoveredRow.current = next;
    };
    // Tabbing away should not leave a second row and its actions highlighted.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") clearRowHover();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointermove", updateHover, true);
    window.addEventListener("scroll", clearRowHover, true);
    window.addEventListener("pointercancel", clearRowHover, true);
    window.addEventListener("blur", clearRowHover);
    return () => {
      clearRowHover();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointermove", updateHover, true);
      window.removeEventListener("scroll", clearRowHover, true);
      window.removeEventListener("pointercancel", clearRowHover, true);
      window.removeEventListener("blur", clearRowHover);
    };
  }, [clearRowHover]);
  const [dragged, setDragged] = useState<FileFolderSource>();
  const [draggedFolderScope, setDraggedFolderScope] = useState<string | null>();
  const [draggedDocuments, setDraggedDocuments] = useState<FileFolderSource[]>([]);
  const [selection, setSelection] = useState<{ scope?: string | null; ids: Set<string>; anchor: string }>();
  const suppressDragClick = useRef(false);
  useEffect(() => {
    const onPointerDown = () => { suppressDragClick.current = false; };
    const onClick = (event: MouseEvent) => {
      if (event.detail === 0) return;
      if (suppressDragClick.current) {
        suppressDragClick.current = false;
        // dnd-kit stops propagation, which still allows an anchor's default action.
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.target instanceof Element && !event.target.closest(
        "[data-file-hover-row], button, a, input, textarea, select, label, [contenteditable], [role='button'], [role='menuitem']",
      )) {
        setSelection(undefined);
      }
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
  const [renamingFolder, setRenamingFolder] = useState(false);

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
    mutationKey: fileFoldersKey,
    mutationFn: (change: FileFolderItem | FileFolderItem[]) => writeOperation(async () => {
      for (const item of Array.isArray(change) ? change : [change]) {
        await call<void>("save_file_folder_item", { item });
      }
    }),
    onMutate: async change => {
      await client.cancelQueries({ queryKey: fileFoldersKey });
      const previous = client.getQueryData<FileFolderItem[]>(fileFoldersKey);
      const updates = Array.isArray(change) ? change : [change];
      const ids = new Set(updates.map(item => item.id));
      client.setQueryData<FileFolderItem[]>(fileFoldersKey, saved => [
        ...(saved ?? []).filter(entry => !ids.has(entry.id)), ...updates,
      ]);
      return previous;
    },
    onError: (_error, change, previous) => {
      if (!Array.isArray(change)) client.setQueryData(fileFoldersKey, previous);
    },
    // Each save commits independently. Refetch the persisted order even after a partial failure.
    onSettled: () => client.invalidateQueries({ queryKey: fileFoldersKey }),
  });
  const documentMove = useMutation({
    mutationFn: ({ placements, orderMoves, ownership }: DocumentMove) => writeOperation(async () => {
      if (ownership) return call<void>("place_documents", ownership);
      for (const step of orderMoves) await moveDocument(step);
      for (const item of placements) await call<void>("save_file_folder_item", { item });
    }),
    onMutate: async ({ placements, orderMoves, preview, ownership }) => {
      await client.cancelQueries({ queryKey: documentsKey });
      if (orderMoves.length || ownership) client.setQueryData(documentsKey, preview);
      if (placements.length) {
        const movedIds = new Set(placements.map(item => item.id));
        client.setQueryData<FileFolderItem[]>(fileFoldersKey, saved => [
          ...(saved ?? []).filter(item => !movedIds.has(item.id)), ...placements,
        ]);
      }
    },
    // The existing commands commit individually. Reload persisted state even
    // after an error, since some writes may already have succeeded.
    onSettled: () => client.invalidateQueries({ queryKey: documentsKey }),
  });
  const folderPlaceMutation = useMutation({
    mutationFn: ({ id, target }: { id: string; target: { moduleId: string | null; parentId: string | null; anchor?: string; after?: boolean } }) =>
      writeOperation(() => call<void>("place_folder", { id, target })),
    onSettled: () => client.invalidateQueries({ queryKey: documentsKey }),
  });
  const deleteMutation = useMutation({
    mutationFn: ({ folder, contents }: FolderDeletion) => writeOperation(() =>
      call<FolderContents | null>("delete_file_folder_contents", { folderId: folder.id, expected: contents })),
    onSettled: () => client.invalidateQueries({ queryKey: documentsKey }),
  });
  const savingFolders = useIsMutating({ mutationKey: fileFoldersKey }) > 0;
  const busy = savingFolders || folderPlaceMutation.isPending || documentMove.isPending || deleteMutation.isPending;
  const createDisabled = busy || loadingFolders || !!folderError;
  const openDialog = (next: FolderDialog) => {
    folderMutation.reset();
    documentMove.reset();
    folderPlaceMutation.reset();
    deleteMutation.reset();
    setRenamingFolder(next.kind === "rename");
    setName(next.kind === "rename" ? next.folder.name : "");
    setDialog(next);
  };
  const createFolder = (folderId: string | null, scope: string | null | undefined = moduleId) => openDialog({
    kind: "create",
    folderId,
    moduleId: scope === undefined && folderId !== null ? byId.get(folderId)?.moduleId : scope ?? undefined,
  });
  const visibleFiles = (parent: string | null, scope: string | null): DocumentRecord[] => [
    ...visibleFolders(parent, scope).flatMap(folder =>
      collapsed.has(folder.id) ? [] : visibleFiles(folder.id, scope)),
    ...filesIn(parent, scope),
  ];
  const visibleDocs = (moduleId ? [moduleId] : orderedScopes)
    .flatMap(scope => visibleFiles(null, scope));
  const activeSelection = selection && selection.scope === moduleId ? selection : undefined;
  const selectFile = (event: ReactMouseEvent<HTMLElement>, id: string) => {
    if (!event.shiftKey && !event.metaKey && !event.ctrlKey) {
      setSelection(undefined);
      return;
    }
    event.preventDefault();
    const anchor = activeSelection?.anchor;
    const start = visibleDocs.findIndex(doc => doc.id === anchor);
    const end = visibleDocs.findIndex(doc => doc.id === id);
    if (event.shiftKey && start >= 0 && end >= 0) {
      const range = visibleDocs.slice(Math.min(start, end), Math.max(start, end) + 1);
      setSelection({ scope: moduleId, ids: new Set(range.map(doc => doc.id)), anchor: visibleDocs[start].id });
      return;
    }
    const ids = new Set(event.shiftKey ? [] : activeSelection?.ids);
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    setSelection(ids.size ? { scope: moduleId, ids, anchor: id } : undefined);
  };
  const documentSources = (id: string): FileFolderSource[] => {
    const group = activeSelection?.ids.has(id)
      ? visibleDocs.filter(doc => activeSelection.ids.has(doc.id)).map(doc => doc.id)
      : [id];
    return group.map(id => ({ kind: "document", id, folderId: fileParent(id) }));
  };
  const canMove = (sources: FileFolderSource[], folderId: string | null) =>
    sources.some(source => source.kind === "document"
      ? fileParent(source.id) !== folderId
      : canMoveTo(source, folderId, byId));
  const canPlace = (folderId: string | null, scope: string | null, sources = draggedDocuments) =>
    !busy && sources.length > 0 && sources.every(({ id }) => {
      const doc = docsById.get(id);
      return !!doc && (canChangeOwner || doc.moduleId === scope);
    }) && sources.some(({ id }) => fileParent(id) !== folderId || docsById.get(id)?.moduleId !== scope);
  const folderSubtreeIds = (folderId: string) => {
    const ids = new Set<string>([folderId]);
    const queue = [folderId];
    for (const current of queue) {
      for (const child of foldersByParent.get(current) ?? []) {
        if (!ids.has(child.id)) {
          ids.add(child.id);
          queue.push(child.id);
        }
      }
    }
    return ids;
  };
  const canPlaceFolder = (folderId: string | null, scope: string | null, source = dragged, sourceScope = draggedFolderScope) => {
    if (busy || source?.kind !== "folder") return false;
    if (source.folderId === folderId && sourceScope === scope) return false;
    for (let ancestor = folderId; ancestor !== null; ancestor = byId.get(ancestor)?.folderId ?? null) {
      if (ancestor === source.id) return false;
    }
    if (!canChangeOwner) {
      const subtree = folderSubtreeIds(source.id);
      const crossesDocOwner = allDocs.some(doc => {
        const parent = fileParent(doc.id);
        return parent !== null && subtree.has(parent) && doc.moduleId !== scope;
      });
      if (crossesDocOwner) return false;
    }
    return true;
  };
  const canDropAtRoot = (scope: string | null) => canPlace(null, scope) || canPlaceFolder(null, scope);
  const placeFolder = (id: string, scope: string | null, parentId: string | null, anchor?: string, after = false, closeDialog = false, onPlaced?: () => void) => {
    folderPlaceMutation.mutate({ id, target: { moduleId: scope, parentId, anchor, after } }, {
      onSuccess: () => { if (closeDialog) setDialog(null); onPlaced?.(); },
    });
    if (parentId !== null) setFolderOpen(parentId, true);
  };
  const moveDocuments = (sources: FileFolderSource[], folderId: string | null, edge?: Omit<DocumentOrderMove, "id">, closeDialog = false) => {
    const documents = sources.flatMap(source => {
      const doc = docsById.get(source.id);
      return doc ? [doc] : [];
    });
    const placements: FileFolderItem[] = documents.filter(doc => fileParent(doc.id) !== folderId).map(({ id }) => ({
      kind: "placement", id, folder_id: folderId, sort_order: savedItems.get(id)?.sort_order ?? 0,
    }));
    const orderMoves: DocumentOrderMove[] = [];
    const preview = [...allDocs];
    const place = (group: DocumentRecord[], targetId: string, after: boolean) => {
      // Repeated inserts after the same target must run in reverse order.
      for (const doc of after ? [...group].reverse() : group) {
        const from = preview.findIndex(({ id }) => id === doc.id);
        const target = preview.findIndex(({ id }) => id === targetId);
        const to = target + Number(after) - Number(from < target);
        if (from === to) continue;
        preview.splice(from, 1);
        preview.splice(to, 0, doc);
        orderMoves.push({ id: doc.id, targetId, after });
      }
    };
    if (edge) {
      const target = docsById.get(edge.targetId);
      const siblings = target ? filesIn(folderId, target.moduleId).map(({ id }) => id) : [];
      const selected = new Set(documents.map(({ id }) => id));
      const next = siblings.filter(id => !selected.has(id));
      next.splice(next.indexOf(edge.targetId) + Number(edge.after), 0, ...selected);
      if (placements.length || siblings.some((id, index) => id !== next[index])) {
        place(documents, edge.targetId, edge.after);
      }
    } else if (placements.length && documents.length > 1) {
      for (const group of groupByParent(documents, doc => doc.moduleId).values()) {
        const last = group[group.length - 1];
        const ids = new Set(group.map(doc => doc.id));
        const inOrder = allDocs.filter(doc => ids.has(doc.id)).every((doc, index) => doc.id === group[index].id);
        if (!inOrder) place(group.slice(0, -1), last.id, false);
      }
    }
    if (!placements.length && !orderMoves.length) return;
    documentMove.mutate({ placements, orderMoves, preview }, { onSuccess: () => { if (closeDialog) setDialog(null); } });
    if (folderId !== null) setFolderOpen(folderId, true);
  };
  const move = (sources: FileFolderSource[], folderId: string | null, closeDialog = false) => {
    if (busy || !canMove(sources, folderId)) return;
    const source = sources[0];
    if (source.kind === "document") {
      moveDocuments(sources, folderId, undefined, closeDialog);
      return;
    }
    const saved = savedItems.get(source.id);
    if (saved?.kind !== "folder") return;
    folderMutation.mutate({ ...saved, parent_id: folderId, sort_order: 0 }, { onSuccess: () => { if (closeDialog) setDialog(null); } });
    if (folderId !== null) setFolderOpen(folderId, true);
  };
  const canInsert = (targetId: string) => {
    const target = docsById.get(targetId);
    return !busy && !!target && draggedDocuments.length > 0 && draggedDocuments.every(source =>
      source.id !== targetId && docsById.has(source.id) && (canChangeOwner || docsById.get(source.id)?.moduleId === target.moduleId));
  };
  const placeAcrossModules = (scope: string | null, folderId: string | null, anchor?: string, after = false, sources = draggedDocuments, closeDialog = false, onPlaced?: () => void) => {
    const ids = sources.map(source => source.id);
    const selected = new Set(ids);
    const moduleName = modules.find(module => module.id === scope)?.name ?? null;
    const batch = ids.map(id => ({ ...docsById.get(id)!, moduleId: scope, moduleName }));
    const preview = allDocs.filter(doc => !selected.has(doc.id));
    const index = anchor === undefined ? preview.length : preview.findIndex(doc => doc.id === anchor) + Number(after);
    preview.splice(index, 0, ...batch);
    const placements: FileFolderItem[] = ids.filter(id => fileParent(id) !== folderId).map(id => ({
      kind: "placement", id, folder_id: folderId, sort_order: savedItems.get(id)?.sort_order ?? 0,
    }));
    documentMove.mutate({ placements, orderMoves: [], preview, ownership: { ids, target: { moduleId: scope, folderId, anchor, after } } }, { onSuccess: () => { if (closeDialog) setDialog(null); onPlaced?.(); } });
    if (folderId !== null) setFolderOpen(folderId, true);
  };
  const crossesModules = (scope: string | null) => draggedDocuments.some(({ id }) => docsById.get(id)?.moduleId !== scope);
  const insert = (targetId: string, after: boolean) => {
    const target = docsById.get(targetId);
    if (!target || !canInsert(targetId)) return;
    const folderId = fileParent(targetId);
    if (crossesModules(target.moduleId)) placeAcrossModules(target.moduleId, folderId, targetId, after);
    else moveDocuments(draggedDocuments, folderId, { targetId, after });
  };
  const folderSiblings = (targetId: string, scope?: string | null) => {
    if (dragged?.kind !== "folder" || scope !== draggedFolderScope || targetId === dragged.id) return;
    const target = byId.get(targetId);
    if (!target || target.folderId !== dragged.folderId) return;
    const siblings = visibleFolders(target.folderId, scope);
    if (siblings.some(folder => folder.id === dragged.id)) return siblings;
  };
  const insertFolder = (targetId: string, after: boolean, scope?: string | null) => {
    const siblings = folderSiblings(targetId, scope);
    const source = dragged && byId.get(dragged.id);
    if (!siblings || !source) return;
    const reordered = siblings.filter(folder => folder.id !== source.id);
    const targetIndex = reordered.findIndex(folder => folder.id === targetId);
    reordered.splice(targetIndex + Number(after), 0, source);
    if (siblings.every((folder, index) => folder.id === reordered[index].id)) return;

    // Replace only the slots visible in this module, keeping the other siblings in place.
    const visibleIds = new Set(siblings.map(folder => folder.id));
    let nextVisible = 0;
    const updates = (foldersByParent.get(source.folderId) ?? []).flatMap((folder, index) => {
      const id = visibleIds.has(folder.id) ? reordered[nextVisible++].id : folder.id;
      const saved = savedItems.get(id);
      const sort_order = index + 1;
      return saved?.kind === "folder" && saved.sort_order !== sort_order ? [{ ...saved, sort_order }] : [];
    });
    if (updates.length) folderMutation.mutate(updates);
  };
  const folderMove = (folder: FileFolder, scope?: string | null) => {
    const source: FileFolderSource = { ...folder, kind: "folder" };
    return () => openDialog({ kind: "move", sources: [source], scope });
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
  const itemRows = (parent: string | null, depth: number, scope?: string | null): ReactNode => {
    const indent = Math.min(depth, 8) * 16;
    const fileIndent = indent + (parent === null && scope === null ? 0 : folders.length ? 20 : 0);
    return <>
      {parent === null && scope !== undefined && <FileRootIndicator scope={scope} position="first-folder" />}
      {visibleFolders(parent, scope).map(folder => <FolderRow key={folder.id} folder={folder} scope={scope} indent={indent}
        open={!collapsed.has(folder.id)} onOpen={setFolderOpen} disabled={busy} draggingFolder={dragged?.kind === "folder"}
        onNew={canCreate ? () => createFolder(folder.id, scope) : undefined}
        onRename={() => openDialog({ kind: "rename", folder })}
        onMove={folderMove(folder, scope)}
        onDeleteContents={!native && !loadingDocs && !error
          ? () => confirmDeletion(folder) : undefined}
        onDelete={() => {
          const saved = savedItems.get(folder.id);
          if (saved?.kind === "folder") folderMutation.mutate({ ...saved, deleted: true });
        }}>
        {!collapsed.has(folder.id) && itemRows(folder.id, depth + 1, scope)}
      </FolderRow>)}
      {parent === null && scope !== undefined && <FileRootIndicator scope={scope} position="first-pdf" indent={dragged?.kind === "folder" ? 0 : fileIndent} />}
      {filesIn(parent, scope).map(doc => <FileRow key={doc.id} doc={doc} disabled={busy}
          selected={activeSelection?.ids.has(doc.id) ?? false}
          active={activeDocumentId === doc.id}
          dragging={draggedDocuments.some(source => source.id === doc.id)}
          onSelect={event => selectFile(event, doc.id)}
          onOpen={onOpen} alternateOpen={alternateOpen}
          indent={fileIndent}
          onNewFolder={canCreate && !native && !createDisabled ? () => createFolder(parent, scope) : undefined}
          onMove={!busy && (canChangeOwner || folders.length) ? () => openDialog({ kind: "move", sources: documentSources(doc.id), scope }) : undefined} />)}
    </>;
  };
  const moveToScope = (sources: FileFolderSource[], destination: string | null) => {
    const source = sources[0];
    if (source.kind === "folder") {
      const roots = visibleFolders(null, destination).filter(folder => folder.id !== source.id);
      placeFolder(source.id, destination, null, roots[roots.length - 1]?.id, true, true);
    } else {
      placeAcrossModules(destination, null, undefined, false, sources, true);
    }
  };
  const moving = dialog?.kind === "move" ? dialog.sources : null;
  const movingScope = dialog?.kind === "move" ? dialog.scope : undefined;
  const moduleDestinations = moving?.[0]?.kind === "folder" || canChangeOwner
    ? [...modules, { id: null, name: "Unassigned" }].filter(({ id }) =>
      moving?.[0]?.kind === "folder"
        ? canPlaceFolder(null, id, moving[0], movingScope)
        : moving && canPlace(null, id, moving) && moving.some(({ id: pdf }) => docsById.get(pdf)?.moduleId !== id))
    : [];
  const deletion = dialog?.kind === "deleteContents" ? dialog : null;
  const pdfCount = deletion?.contents.documentIds.length ?? 0;
  const subfolderCount = deletion?.contents.subfolderIds.length ?? 0;
  const deleteError = deleteMutation.error ?? error ?? folderError;
  const destinations = (parent: string | null, depth: number): ReactNode => foldersByParent.get(parent)?.map(folder => {
    if (moving?.[0]?.kind === "folder" && folder.id === moving[0].id) return null;
    return <div key={folder.id}>
      <Button variant="ghost" className="w-full justify-start" style={{ paddingInlineStart: 10 + Math.min(depth, 8) * 16 }}
        disabled={!moving || busy || !canMove(moving, folder.id)} onClick={() => { if (moving) move(moving, folder.id, true); }}>
        <Folder className="text-muted-foreground" /><MiddleTruncate text={folder.name} />
      </Button>
      {destinations(folder.id, depth + 1)}
    </div>;
  });
  const draggedDoc = dragged?.kind === "document" ? docsById.get(dragged.id) : undefined;
  const draggedFolder = dragged?.kind === "folder" ? byId.get(dragged.id) : undefined;
  const problem = error ?? folderError ?? (!dialog ? folderMutation.error : null) ?? (!dialog ? folderPlaceMutation.error : null) ?? (!dialog ? documentMove.error : null);

  const dragSources = dragged?.kind === "folder" ? [dragged] : draggedDocuments;
  const clearDrag = () => {
    draggingPointer.current = false;
    clearRowHover();
    setDragged(undefined);
    setDraggedFolderScope(undefined);
    setDraggedDocuments([]);
  };

  const ListTrigger = native || !canCreate ? "div" : ContextMenuTrigger;
  return <ContextMenu disabled={native}>
    {renderActions?.(<ToolButton label="New folder" disabled={createDisabled}
      onClick={() => createFolder(null)}><FolderPlus /></ToolButton>)}
    <ListTrigger data-file-browser className={listClassName ?? "min-h-full select-auto"} onDragOver={(event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }} onDrop={(event: DragEvent) => receiveDocumentDrop(event, moduleId)}>
      <DndContext sensors={sensors} measuring={{ droppable: { strategy: MeasuringStrategy.Always } }} collisionDetection={args => {
        // dnd-kit shifts measured areas by the distance scrolled, but the sticky top one stays
        // put. Without measuring it live, a drop after auto-scrolling there did nothing.
        const droppableRects = new Map(args.droppableRects);
        const sticky = args.droppableContainers.find(container => container.id === "root:unassigned-top")?.node.current;
        if (sticky) droppableRects.set("root:unassigned-top", sticky.getBoundingClientRect());
        const hits = pointerWithin({
          ...args, droppableRects, droppableContainers: args.droppableContainers.filter(container => {
            const target = container.data.current;
            if (!dragged || !target) return false;
            if (target.kind === "root") return canDropAtRoot(target.scope);
            if (typeof target.id !== "string") return false;
            if (target.kind === "folder" && dragged.kind === "document" && target.scope !== undefined)
              return canPlace(target.id, target.scope);
            if (target.kind === "folder" && dragged.kind === "folder" && target.scope !== undefined)
              return canPlaceFolder(target.id, target.scope);
            if (target.kind === "folder") return canMove(dragSources, target.id);
            if (target.kind === "folder-edge") return !!folderSiblings(target.id, target.scope)
              || (target.scope !== undefined && canPlaceFolder(byId.get(target.id)?.folderId ?? null, target.scope));
            return target.kind === "edge" && canInsert(target.id);
          }),
        });
        if (hits.length <= 1) return hits;
        const priority = (id: unknown) => {
          const target = args.droppableContainers.find(container => container.id === id)?.data.current;
          if (target?.surface === "unassigned-top") return -1;
          return target?.kind === "root" && target.position === "after" ? 1 : 0;
        };
        return [...hits].sort((a, b) => priority(a.id) - priority(b.id));
      }}
        onDragStart={({ active }) => {
          draggingPointer.current = true;
          clearRowHover();
          suppressDragClick.current = true;
          const source = active.data.current;
          if (typeof source?.id !== "string") return;
          if (source.kind === "folder") {
            const folder = byId.get(source.id);
            if (folder) {
              setDragged({ ...folder, kind: "folder" });
              setDraggedFolderScope(source.scope);
            }
          } else if (source.kind === "document") {
            setDragged({ kind: "document", id: source.id, folderId: fileParent(source.id) });
            setDraggedDocuments(documentSources(source.id));
            if (!activeSelection?.ids.has(source.id)) setSelection(undefined);
          }
        }}
        onDragCancel={clearDrag}
        onDragEnd={({ over }) => {
          const target = over?.data.current;
          try {
            if (!dragged || busy || !target) return;
            if (target.kind === "root") {
              const onPlaced = moduleId && target.surface === "unassigned-top" ? onUnassigned : undefined;
              if (dragged.kind === "folder") {
                if (!canPlaceFolder(null, target.scope)) return;
                const roots = visibleFolders(null, target.scope).filter(folder => folder.id !== dragged.id);
                const anchor = target.position === "header" ? roots[0]?.id : roots[roots.length - 1]?.id;
                placeFolder(dragged.id, target.scope, null, anchor, target.position === "after", false, onPlaced);
                return;
              }
              if (!canPlace(null, target.scope)) return;
              if (crossesModules(target.scope)) {
                const selected = new Set(draggedDocuments.map(source => source.id));
                const anchor = target.position === "after" ? undefined : filesIn(null, target.scope).find(doc => !selected.has(doc.id))?.id;
                placeAcrossModules(target.scope, null, anchor, false, draggedDocuments, false, onPlaced);
              } else {
                const selected = new Set(draggedDocuments.map(source => source.id));
                const roots = filesIn(null, target.scope).filter(doc => !selected.has(doc.id));
                const anchor = target.position === "after" ? roots[roots.length - 1] : roots[0];
                moveDocuments(dragSources, null, anchor ? { targetId: anchor.id, after: target.position === "after" } : undefined);
              }
              return;
            }
            if (typeof target.id !== "string") return;
            if (target.kind === "folder") {
              if (dragged.kind === "document" && target.scope !== undefined) {
                if (!canPlace(target.id, target.scope)) return;
                if (crossesModules(target.scope)) placeAcrossModules(target.scope, target.id);
                else move(dragSources, target.id);
              } else if (dragged.kind === "folder" && target.scope !== undefined) {
                if (!canPlaceFolder(target.id, target.scope)) return;
                placeFolder(dragged.id, target.scope, target.id);
              } else move(dragSources, target.id);
            }
            else if (target.kind === "folder-edge" && typeof target.after === "boolean") {
              if (folderSiblings(target.id, target.scope)) insertFolder(target.id, target.after, target.scope);
              else if (dragged.kind === "folder" && target.scope !== undefined) {
                const parentId = byId.get(target.id)?.folderId ?? null;
                if (canPlaceFolder(parentId, target.scope)) placeFolder(dragged.id, target.scope, parentId, target.id, target.after);
              }
            }
            else if (target.kind === "edge" && typeof target.after === "boolean") insert(target.id, target.after);
          } finally {
            clearDrag();
          }
        }}>
        {!compact && <UnassignedTopDropTarget enabled={canDropAtRoot(null)} />}
        <div ref={hoverBoundary} onPointerLeave={clearRowHover} className={`mx-auto grid w-full grid-cols-1 ${compact ? "gap-2 px-2 pt-1 pb-9" : "max-w-md gap-6 px-4 py-8"}`}>
          {problem && <p role="alert" className="text-center text-sm text-destructive [overflow-wrap:anywhere]">{problem.message}</p>}
          {(loadingDocs || loadingFolders) && !problem && <p role="status" className="text-center text-sm text-muted-foreground">Loading files…</p>}
          {!loadingDocs && !loadingFolders && !problem && !docs.length && !visibleFolders(null, moduleId).length && (moduleId || !folders.length) && (hasReferences
            // Something is already here, so the invitation stays out of its way.
            ? canCreate && isTauri() && <div className="flex flex-wrap items-center gap-2 px-2 text-sm text-muted-foreground">
              <Button variant="ghost" size="sm" className="-ml-2.5 text-foreground" onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Button>
              <span>or drop them here</span>
            </div>
            : <div className="flex flex-col items-center gap-2 px-2 py-4 text-center text-sm text-muted-foreground">
              <p>{canCreate && isTauri() ? "Drop files here" : "No files yet"}</p>
              {canCreate && isTauri() && <Button variant="ghost" className="text-foreground" onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Button>}
            </div>)}
          <div className="relative">
            {moduleId ? <div className="relative">
              {showReferences && <ReferencesPlace onOpenPage={onOpen} moduleId={moduleId} moduleName={modules.find(module => module.id === moduleId)?.name || "Untitled module"} />}
              <ul aria-label="Files">{itemRows(null, 0, moduleId)}
                <FileRootIndicator scope={moduleId} position="last-pdf" indent={folders.length ? 20 : 0} />
              </ul>
              <FileRootDropTarget scope={moduleId} enabled={canDropAtRoot(moduleId)} tall />
            </div> : <div className="space-y-5">
              {orderedScopes.map((scope, index, list) => {
                const title = scope === null ? "Unassigned" : (modules.find(module => module.id === scope)?.name ?? docsByModule.get(scope)?.[0]?.moduleName) || "Untitled module";
                return <section key={scope ?? "unassigned"} aria-label={title} className="relative">
                  {scope !== null && <h2 className="relative mb-1 text-sm font-semibold">
                    {(scope && renderModuleHeading?.(scope, title, `${rowInteraction} block truncate rounded-md px-2 py-1.5`))
                      || <span className="block truncate px-2 py-1.5" title={title}>{title}</span>}
                    <FileRootDropTarget scope={scope} position="header" enabled={canDropAtRoot(scope)} />
                  </h2>}
                  {showReferences && scope !== null && <ReferencesPlace onOpenPage={onOpen} moduleId={scope} moduleName={title} />}
                  <ul>{itemRows(null, 0, scope)}
                    <FileRootIndicator scope={scope} position="last-pdf" indent={scope === null ? 0 : folders.length ? 20 : 0} />
                  </ul>
                  <FileRootDropTarget scope={scope} enabled={canDropAtRoot(scope)} tall={index === list.length - 1} />
                </section>;
              })}
            </div>}
          </div>
          {createPortal(<DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>{(draggedDoc || draggedFolder) && <div inert aria-hidden className="relative isolate">
            {draggedDocuments.length > 2 && <div className="floating-surface absolute inset-0 -z-20 translate-x-2 translate-y-2 rounded-md shadow-md" />}
            {draggedDocuments.length > 1 && <div className="floating-surface absolute inset-0 -z-10 translate-x-1 translate-y-1 rounded-md shadow-md" />}
            <div className={`${rowClass} floating-surface cursor-grabbing shadow-md`}>
              {draggedFolder && <FolderLabel folder={draggedFolder} open={!collapsed.has(draggedFolder.id)} />}
              {draggedDoc && <FileLabel doc={draggedDoc} />}
            </div>
          </div>}</DragOverlay>, document.body)}
        </div>
      </DndContext>
    </ListTrigger>
    {canCreate && <ContextMenuContent>
      <ContextMenuItem disabled={createDisabled} onClick={() => createFolder(null)}><FolderPlus />New folder</ContextMenuItem>
      <FileCreateMenuItems item={ContextMenuItem} moduleId={moduleId} onWordCreated={compact ? onOpen : undefined} />
    </ContextMenuContent>}
    <NameDialog subject="folder" open={dialog?.kind === "create" || dialog?.kind === "rename"} renaming={renamingFolder}
      name={name} onNameChange={value => {
        if (folderMutation.isError) folderMutation.reset();
        setName(value);
      }} onClose={() => {
        if (folderMutation.isError) folderMutation.reset();
        setDialog(null);
      }} pending={folderMutation.isPending} error={folderMutation.error?.message}
      onSave={() => {
        if (dialog?.kind === "create") {
          const { folderId } = dialog;
          folderMutation.mutate({
            kind: "folder", id: `folder-${crypto.randomUUID()}`, name: name.trim(),
            parent_id: folderId, module_id: dialog.moduleId, sort_order: 0, deleted: false,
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
    <Dialog open={!!moving} onOpenChange={open => { if (!open && !busy) setDialog(null); }}><DialogContent showCloseButton={!busy}>
      <DialogHeader><DialogTitle>Move to…</DialogTitle></DialogHeader>
      {moving && <div className="max-h-[50dvh] overflow-y-auto overscroll-contain">
        <Button variant="ghost" className="w-full justify-start" disabled={busy || !canMove(moving, null)} onClick={() => move(moving, null, true)}>
          <Folder className="text-muted-foreground" />Files
        </Button>
        {destinations(null, 1)}
        {moduleDestinations.map(({ id, name }) => <Button key={id ?? "unassigned"} variant="ghost" disabled={busy} className="w-full justify-start"
          onClick={() => moveToScope(moving, id)}>
          <FolderInput className="text-muted-foreground" /><MiddleTruncate text={name || "Untitled module"} />
        </Button>)}
      </div>}
      {moving && (folderMutation.error || folderPlaceMutation.error || documentMove.error) && <p role="alert" className="text-sm text-destructive">{(folderMutation.error ?? folderPlaceMutation.error ?? documentMove.error)?.message}</p>}
      <DialogFooter><DialogClose render={<Button variant="outline" disabled={busy}>Cancel</Button>} /></DialogFooter>
    </DialogContent></Dialog>
    <Dialog open={!!deletion} onOpenChange={open => { if (!open && !busy) setDialog(null); }}><DialogContent showCloseButton={false}>
      {deletion && <DialogHeader>
        <DialogTitle className="leading-snug">Delete “{deletion.folder.name}” and its contents?</DialogTitle>
        <DialogDescription>
          This removes {pdfCount} {pdfCount === 1 ? "file" : "files"} and {subfolderCount} {subfolderCount === 1 ? "subfolder" : "subfolders"} from every device. This cannot be undone.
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
