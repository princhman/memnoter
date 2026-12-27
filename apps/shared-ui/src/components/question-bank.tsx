import { documentName } from "@/lib/pdf-state";
import { useDocuments } from "@/lib/use-documents";
import { ToolButton } from "@/components/ui/tool-button";
import { ImageActionsMenu, ImagePreviewDialog } from "@/components/image-actions-menu";
import { updatePdfPane, requestPdfPage, readOpenWorksheet, rememberWorksheet, setWorksheetOpen } from "@/lib/pdf-pane";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, ArrowDown, ArrowUp, ArrowUpDown, Crop, FilePlus2, Maximize2, Ellipsis, GripVertical, FileText, ListChecks, ListOrdered, Pencil, RotateCcw, Trash2, ListTodo } from "lucide-react";
import { DndContext, DragOverlay, MeasuringStrategy, PointerSensor, useDndContext, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core";
import { call, isNativeHost, postNativeEvent } from "@/lib/backend";
import { QuestionCropImage, QuestionSheet } from "./question-crop-image";
import { nextPartLabel, partStyleLabel, partStyleOf, PART_STYLES, type PartStyle, questionLabel, questionSource, setBankTarget, useBankTarget, useQuestionCropping, partOutline, useBank, useBankEdit, type BankEdit, type Bank } from "@/lib/question-bank";
import { cn } from "@/lib/utils";
import { CropDialog, type Crop as CropBox } from "./image-crop-dialog";
import type { WorksheetCrop } from "@/lib/worksheets";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { WorksheetAttempt } from "./worksheet-attempt";
import { ownPartLabel as own, questionCropSeams, questionHeadingClass, questionPartCountClass, questionReadingLayout, questionReadingWidth } from "./question-reading-layout";
import { useCreateWorksheet, useDeleteWorksheet } from "@/lib/worksheet-session";
import { useMarks, worksheetScore } from "@/lib/worksheet-marks";
import { IS_IPAD } from "@/lib/platform";
import { DropdownMenu, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu";
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from "./ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { useModules } from "@/lib/modules";
import { openTodoCapture } from "./todo/open-capture";
import "./saved-image.css";
import "./question-bank.css";

type ReplacementCrop = NonNullable<BankEdit["crop"]>;

function BankCrop({ moduleId, crop, alt, seam, disabled, onTrim, children }: { moduleId: string; crop: WorksheetCrop; alt: string; seam?: string; disabled: boolean; onTrim: (crop: ReplacementCrop) => Promise<void>; children: React.ReactNode }) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [trimming, setTrimming] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  // As in Notes, selecting the image reveals its actions.
  const [selected, setSelected] = useState(false);
  const figure = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!selected) return;
    const deselect = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (figure.current?.contains(target) || target?.closest("[data-slot='dropdown-menu-content'], [role='dialog']")) return;
      setSelected(false);
    };
    document.addEventListener("pointerdown", deselect, true);
    return () => document.removeEventListener("pointerdown", deselect, true);
  }, [selected]);
  const save = async (box: CropBox) => {
    if (!image?.naturalWidth || !image.naturalHeight) throw new Error("The crop image has not loaded yet.");
    const file = await call<{ bytes: number[]; file_type: string }>("read_file", { moduleId, fileId: crop.assetId });
    const url = URL.createObjectURL(new Blob([new Uint8Array(file.bytes)], { type: file.file_type }));
    try {
      const source = new Image(); source.src = url; await source.decode();
      const width = source.naturalWidth; const height = source.naturalHeight;
      const left = Math.max(0, Math.min(width - 1, Math.round(box.x * width)));
      const top = Math.max(0, Math.min(height - 1, Math.round(box.y * height)));
      const right = Math.max(left + 1, Math.min(width, Math.round((box.x + box.width) * width)));
      const bottom = Math.max(top + 1, Math.min(height, Math.round((box.y + box.height) * height)));
      const canvas = document.createElement("canvas"); canvas.width = right - left; canvas.height = bottom - top;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the cropped image.");
      context.drawImage(source, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not save the cropped image.")), "image/png"));
      const [x, y, w, h] = crop.rect;
      const nextX = x + w * left / width; const nextY = y + h * top / height;
      await onTrim({ sourcePdfFileId: crop.sourcePdfFileId, pageIndex: crop.pageIndex, rotation: crop.rotation,
        rect: [nextX, nextY, Math.min(x + w, x + w * right / width) - nextX, Math.min(y + h, y + h * bottom / height) - nextY],
        pixelSize: [canvas.width, canvas.height], bytes: [...new Uint8Array(await blob.arrayBuffer())] });
      setTrimming(false);
    } finally { URL.revokeObjectURL(url); }
  };
  return <figure ref={figure} data-selected={selected || undefined} className="bank-crop relative w-fit max-w-full" onClick={event => { if (!(event.target as Element).closest("button")) setSelected(true); }}>
    <QuestionCropImage assetId={crop.assetId} pixelSize={crop.pixelSize} alt={alt} seam={seam} onLoad={setImage} />
    <div className="note-image-controls">
      <ImageActionsMenu label="Crop actions">
        <DropdownMenuItem disabled={!image} onClick={() => setPreviewOpen(true)}><Maximize2 />Open image full screen</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={disabled || !image} onClick={() => setTrimming(true)}><Crop />Trim crop</DropdownMenuItem>
        {children}
      </ImageActionsMenu>
    </div>
    <ImagePreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} src={image?.src} alt={alt} />
    {trimming && image && <CropDialog image={image} onCancel={() => setTrimming(false)} onSave={save} />}
  </figure>;
}

type BankDrag = { moduleId: string; rowPartId: string; parentId: string | null; subtreeIds: string[]; folded: boolean; childCount: number; nextChildLabel: string; group: string; label: string; index: number; questionId: string; partId?: string; expectedRevisionId: string; endId: string; preview: { label: string; depth: number }[] };
type DropEdge = "before" | "inside" | "after";
type DropPlan = { edit: BankEdit; cue: string; inside: boolean };
function dropPlan(source: BankDrag, target: BankDrag, edge: DropEdge): DropPlan | null {
  if (source.moduleId !== target.moduleId || (source.questionId === target.questionId && source.subtreeIds.includes(target.rowPartId))) return null;
  const pin = { questionId: source.questionId, partId: source.partId, expectedRevisionId: source.expectedRevisionId };
  if (!source.partId) {
    if (edge === "inside") return {
      edit: { kind: "nestQuestion", questionId: source.questionId, expectedRevisionId: source.expectedRevisionId,
        targetQuestionId: target.questionId, targetParentId: target.rowPartId,
        expectedTargetRevisionId: target.expectedRevisionId, label: target.nextChildLabel, index: target.childCount },
      cue: `Make ${source.label} a part of ${target.label}`, inside: true,
    };
    if (target.partId) return null;
    const insertion = target.index + (edge === "after" ? 1 : 0);
    const index = insertion - (source.index < insertion ? 1 : 0);
    return index === source.index ? null : { edit: { kind: "moveQuestion", ...pin, index }, cue: `${edge === "before" ? "Before" : "After"} ${target.label}`, inside: false };
  }
  if (!target.partId && edge !== "inside") return {
    edit: { kind: "promotePart", ...pin, index: target.index + (edge === "after" ? 1 : 0) },
    cue: `New question ${edge} ${target.label.replace(/^Question /, "")}`, inside: false,
  };
  const parent = edge === "inside" ? target.rowPartId : target.parentId!;
  const sameParent = source.questionId === target.questionId && source.parentId === parent;
  const insertion = edge === "inside" ? target.childCount : target.index + (edge === "after" ? 1 : 0);
  const index = insertion - (sameParent && source.index < insertion ? 1 : 0);
  if (sameParent && index === source.index) return null;
  return {
    edit: { kind: source.questionId === target.questionId ? "reparentPart" : "transferPart", ...pin,
      targetQuestionId: target.questionId, targetParentId: parent, expectedTargetRevisionId: target.expectedRevisionId, index },
    cue: edge === "inside" ? `Inside ${target.label}` : `${edge === "before" ? "Before" : "After"} ${target.label}`,
    inside: edge === "inside",
  };
}
type RowAction = { partStyle?: PartStyle; label: string; icon: React.ReactNode; disabled?: boolean; destructive?: boolean; run: () => void };

// Drag the row, including its label; controls and text fields keep their own
// pointer behaviour. The movement threshold preserves clicks and double-clicks.
function BankRow({ id, data, disabled, actions, labels, children }: { labels?: { current: PartStyle | null; change: (style: PartStyle) => void }; id: string; data: BankDrag; disabled: boolean; actions: RowAction[]; children: React.ReactNode }) {
  const native = isNativeHost();
  const drag = useDraggable({ id, data, disabled });
  const drop = useDroppable({ id, data, disabled });
  const { active, collisions, droppableRects } = useDndContext();
  const edge = collisions?.[0]?.data?.edge as DropEdge | undefined;
  const plan = collisions?.[0]?.data?.plan as DropPlan | undefined;
  const markerY = collisions?.[0]?.data?.markerY as number | undefined;
  const endRect = droppableRects.get(data.endId);
  const rowRect = droppableRects.get(id);
  const showDrop = drop.isOver && active?.id !== id && !!plan;
  return <ContextMenu>
    <ContextMenuTrigger render={<div />} ref={element => { drag.setNodeRef(element); drop.setNodeRef(element); }} {...(native || disabled ? {} : drag.attributes)} role="group" aria-label={data.label} data-bank-row={id}
      onPointerDown={event => {
        if (native) return;
        const target = event.target;
        if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest('button:not([data-bank-drag-label]), input, textarea, select, a, [contenteditable]:not([contenteditable="false"]), [role="menuitem"]')) return;
        drag.listeners?.onPointerDown?.(event);
      }}
      className={cn("bank-drag-row group/heading", questionHeadingClass, !disabled && "cursor-grab active:cursor-grabbing", showDrop && plan?.inside && "bg-primary/10")}>
      {showDrop && !plan?.inside && <span aria-hidden="true" className="bank-drop-line pointer-events-none absolute inset-x-0 h-0.5 bg-primary" style={{ left: data.partId ? 20 : 0, top: markerY !== undefined && rowRect ? markerY - rowRect.top : edge === "after" && endRect && rowRect ? endRect.bottom - rowRect.top + 2 : -3 }} />}
      {native && !disabled && <button type="button" ref={drag.setActivatorNodeRef} {...drag.attributes} {...drag.listeners} className="bank-touch-handle" aria-label={`Drag ${data.label}`}><GripVertical size={18} /></button>}
      {children}
      {native && <DropdownMenu><DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="bank-row-menu" aria-label={`Actions for ${data.label}`} />}><Ellipsis /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={IS_IPAD ? "bank-actions" : undefined}>
          {actions.map(item => {
            if (IS_IPAD && item.partStyle) return null;
            return <Fragment key={item.label}>
              {IS_IPAD && item.destructive && <DropdownMenuSeparator />}
              <DropdownMenuItem disabled={item.disabled} variant={item.destructive ? "destructive" : "default"} onClick={item.run}>{item.icon}{item.label}</DropdownMenuItem>
              {IS_IPAD && labels && item === actions[0] && <>
                <div className="px-3 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Part labels</div>
                <DropdownMenuRadioGroup aria-label="Part labels" value={labels.current ?? ""} className="mx-1 mb-2 grid grid-cols-4 gap-0.5 rounded-xl bg-muted p-0.5">
                  {PART_STYLES.map(({ style, example }) => <DropdownMenuRadioItem key={style} value={style} disabled={item.disabled}
                    showIndicator={false} aria-label={`Label parts ${example}`} className="justify-center rounded-[10px] data-checked:bg-background data-checked:shadow-sm"
                    onClick={() => { if (style !== labels.current) labels.change(style); }}>{partStyleLabel(style, 0)}.</DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>}
            </Fragment>;
          })}
        </DropdownMenuContent>
      </DropdownMenu>}
      {showDrop && <span className="bank-drop-cue" role="status">{plan?.cue}</span>}
    </ContextMenuTrigger>
    <ContextMenuContent>{actions.map(item => <ContextMenuItem key={item.label} disabled={item.disabled} variant={item.destructive ? "destructive" : "default"} onClick={item.run}>{item.icon}{item.label}</ContextMenuItem>)}</ContextMenuContent>
  </ContextMenu>;
}

// Rename in a dialog so the field is not constrained by the part-label gutter.
function EditableLabel({ editing, value, placeholder, renameTitle, onStart, onSave, onCancel, children, ...rest }: { editing: boolean; value: string; placeholder?: string; renameTitle: string; onStart: () => void; onSave: (value: string) => void; onCancel: () => void; children: React.ReactNode } & Omit<React.ComponentProps<"button">, "onDoubleClick">) {
  return <>
    <button type="button" title={isNativeHost() ? undefined : "Right-click to rename"} data-bank-drag-label {...rest} onDoubleClick={onStart} onKeyDown={event => { if (event.key === "F2") { event.preventDefault(); onStart(); } }}>{children}</button>
    {editing && <RenameDialog title={renameTitle} value={value} placeholder={placeholder} onSave={onSave} onCancel={onCancel} />}
  </>;
}

function RenameDialog({ title, value, placeholder, onSave, onCancel }: {
  title: string; value: string; placeholder?: string; onSave: (value: string) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(value);
  return <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
    <DialogContent>
      <form className="grid gap-4" onSubmit={event => {
        event.preventDefault();
        if (name.trim()) onSave(name.trim());
      }}>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <label className="grid gap-2 text-sm font-medium">Name
          <Input autoFocus value={name} placeholder={placeholder} maxLength={120} className="h-9 font-normal"
            onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} />
        </label>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={!name.trim()}>Rename</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

// The bank reads like the worksheet it came from: each question's number, its
// shared crops, then its parts in the margin. Clicking a question or part
// makes it where the next crop goes; crop controls appear on selection.
function openWorksheet(moduleId: string) {
  const id = readOpenWorksheet(moduleId);
  return id ? { moduleId, id } : null;
}

const fileFoldKey = (moduleId: string, source: string) => `file:${moduleId}:${source}`;
const foldStorageKey = "bank-folds";

function readFolds(): Record<string, boolean> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(foldStorageKey) || "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
  } catch { return {}; }
}

export const QUESTION_BANK_ACTIONS_SLOT = "question-bank-actions-slot";

export function QuestionBank({ moduleId, onOpenSource, nativeToolbar = false, nativeWorksheetToolbar = true, headerToolbar = false, hideWhenEmpty = false, questionReference, worksheetReference, onCloseWorksheetReference }: { questionReference?: string; worksheetReference?: string; onCloseWorksheetReference?: () => void; moduleId: string; onOpenSource?: (documentId: string) => void; nativeToolbar?: boolean; nativeWorksheetToolbar?: boolean; headerToolbar?: boolean; hideWhenEmpty?: boolean }) {
  const { data: modules } = useModules();
  const addToTodo = (questionId: string, title: string) => {
    const name = modules?.find(module => module.id === moduleId)?.name || "Untitled module";
    const label = `${name} / ${/^\d+$/.test(title) ? `Question ${title}` : title}`;
    if (isNativeHost()) {
      postNativeEvent("captureTodo", {
        module_id: moduleId, title: "", source: { type: "question", module_id: moduleId, question_id: questionId, label },
      });
      return;
    }
    openTodoCapture({ moduleId, label, source: { type: "question", moduleId, questionId, label } });
  };
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setToolbarSlot(headerToolbar ? document.getElementById(QUESTION_BANK_ACTIONS_SLOT) : null);
  }, [headerToolbar]);
  const { data: savedBank, error, isLoading, refetch } = useBank(moduleId, true);
  const [pendingBank, setPendingBank] = useState<{ moduleId: string; bank: Bank; received?: boolean } | null>(null);
  const bank = pendingBank?.moduleId === moduleId ? pendingBank.bank : savedBank;
  useEffect(() => {
    // React Query may structurally share the receipt rather than preserve its
    // object identity. Match the resulting question revisions and order.
    if (pendingBank?.moduleId === moduleId && pendingBank.received && savedBank &&
      Object.keys(pendingBank.bank.questions).length === Object.keys(savedBank.questions).length &&
      Object.entries(pendingBank.bank.questions).every(([id, question]) => savedBank.questions[id]?.revisionId === question.revisionId && savedBank.questions[id]?.order === question.order && savedBank.questions[id]?.deleted === question.deleted)) setPendingBank(null);
  }, [moduleId, pendingBank, savedBank]);
  const { data: allDocuments = [], isPending: loadingSources } = useDocuments(moduleId);
  const sourceNames = new Map(allDocuments.filter(doc => doc.kind === "pdf").map(doc => [doc.id, documentName(doc.name)]));
  const missingSource = loadingSources ? "Loading source…" : "Source unavailable";
  const edit = useBankEdit(moduleId);
  const createWorksheet = useCreateWorksheet(moduleId);
  const deleteWorksheet = useDeleteWorksheet(moduleId);
  const marks = useMarks(moduleId);
  const [deletingWorksheet, setDeletingWorksheet] = useState<{ id: string; title: string } | null>(null);
  const [deletingSource, setDeletingSource] = useState<{ name: string; ids: string[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const [selectedQuestions, setSelectedQuestions] = useState<Set<string>>(new Set());
  const [worksheetTitle, setWorksheetTitle] = useState("");
  const [namingWorksheet, setNamingWorksheet] = useState(false);
  // The open worksheet survives reloads and relaunches, per module.
  const [activeAttempt, setActiveAttemptState] = useState<{ moduleId: string; id: string } | null>(() => openWorksheet(moduleId));
  const setActiveAttempt = useCallback((next: { moduleId: string; id: string } | null) => {
    setActiveAttemptState(next);
    rememberWorksheet(moduleId, next?.moduleId === moduleId ? next.id : null);
  }, [moduleId]);
  const closeWorksheet = useCallback(() => setActiveAttempt(null), [setActiveAttempt]);
  useEffect(() => {
    if (!savedBank || !activeAttempt || activeAttempt.moduleId !== moduleId) return;
    const attempt = savedBank.attempts[activeAttempt.id];
    if (!attempt || attempt.deleted) setActiveAttempt(null);
  }, [savedBank, activeAttempt?.id, moduleId]);
  const worksheetOpen = activeAttempt?.moduleId === moduleId;
  useEffect(() => {
    if (!worksheetOpen) return;
    setWorksheetOpen(moduleId, closeWorksheet);
    return () => setWorksheetOpen(moduleId, null);
  }, [moduleId, worksheetOpen, closeWorksheet]);
  const target = useBankTarget(moduleId, bank);
  const targetRevision = target && bank?.questions[target.questionId]?.revisionId;
  const choosingCrop = useQuestionCropping(moduleId, targetRevision ? questionSource(bank?.revisions[targetRevision]) : undefined);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [reordering, setReordering] = useState(false);
  const [reorderFolds, setReorderFolds] = useState<Record<string, boolean>>({});
  const section = useRef<HTMLElement>(null);
  const previousQuestionReference = useRef(questionReference);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const suppressClickUntil = useRef(0);
  const dropBoundary = useRef<{ id: string; edge: DropEdge; plan: DropPlan | null } | null>(null);
  const hoverOpen = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const clearHover = () => { if (hoverOpen.current) clearTimeout(hoverOpen.current.timer); hoverOpen.current = null; };
  useEffect(() => () => clearHover(), [moduleId]);
  const saving = useRef(false);
  const [dragging, setDragging] = useState<BankDrag | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const [busy, setBusy] = useState(false); const [failure, setFailure] = useState("");
  const [folds, setFolds] = useState(readFolds);
  const visibleFolds = reordering ? reorderFolds : folds;
  const toggle = (key: string) => {
    if (reordering) { setReorderFolds(previous => ({ ...previous, [key]: !previous[key] })); return; }
    const folded = !folds[key];
    setFolds(previous => ({ ...previous, [key]: folded }));
    // All modules can have several banks open at once, each with its own state.
    try { localStorage.setItem(foldStorageKey, JSON.stringify({ ...readFolds(), [key]: folded })); } catch {}
  };
  const questions = Object.entries(bank?.questions ?? {}).filter(([, q]) => !q.deleted).sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));
  const [showAllWorksheets, setShowAllWorksheets] = useState(false);
  const worksheets = Object.entries(savedBank?.attempts ?? {})
    .filter(([, attempt]) => !attempt.deleted)
    .reverse()
    .sort(([, a], [, b]) => Number(!!a.finished) - Number(!!b.finished));
  // Reorder uses the saved module order so cross-file drag targets keep their meaning.
  const questionOrder = new Map(questions.map(([qid], index) => [qid, index]));
  const questionsBySource = new Map<string | undefined, typeof questions>();
  for (const entry of questions) {
    const source = questionSource(bank?.revisions[entry[1].revisionId]);
    const group = questionsBySource.get(source);
    if (group) group.push(entry);
    else questionsBySource.set(source, [entry]);
  }
  const shownQuestions = reordering ? questions : [...questionsBySource.values()].flat();
  useEffect(() => { setFailure(""); setReordering(false); setReorderFolds({}); setPicking(false); setSelectedQuestions(new Set()); setWorksheetTitle(""); setShowAllWorksheets(false); setActiveAttemptState(openWorksheet(moduleId)); }, [moduleId]);
  useEffect(() => {
    if (!savedBank) return;
    if (worksheetReference && savedBank.attempts[worksheetReference] && !savedBank.attempts[worksheetReference].deleted) {
      setActiveAttempt({ moduleId, id: worksheetReference });
    } else if (questionReference && savedBank.questions[questionReference] && !savedBank.questions[questionReference].deleted) {
      setActiveAttempt(null);
      const question = savedBank.questions[questionReference];
      const revision = savedBank.revisions[question.revisionId];
      const source = questionSource(revision);
      setFolds(previous => ({
        ...previous,
        [`${moduleId}:${questionReference}:${revision?.rootPartId}`]: false,
        ...(source ? { [fileFoldKey(moduleId, source)]: false } : {}),
      }));
    }
  }, [moduleId, questionReference, worksheetReference, !!savedBank]);
  useEffect(() => {
    const returningToBank = previousQuestionReference.current && !questionReference;
    previousQuestionReference.current = questionReference;
    if (returningToBank) section.current?.closest(".app-scroll-container")?.scrollTo(0, 0);
    if (!questionReference || worksheetOpen || !savedBank) return;
    const frame = requestAnimationFrame(() => {
      const question = section.current?.querySelector(`[data-question-id="${CSS.escape(questionReference)}"]`);
      question?.scrollIntoView({ block: "start", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [questionReference, worksheetOpen, !!savedBank]);
  const changeMode = (enabled: boolean) => {
    if (dragging || busy) return;
    const rows = section.current?.querySelectorAll<HTMLElement>("[data-bank-row]");
    const viewportTop = section.current?.closest("main")?.getBoundingClientRect().top ?? 0;
    const visible = rows && [...rows].find(row => row.getBoundingClientRect().bottom > viewportTop);
    anchor.current = visible ? { id: visible.dataset.bankRow!, top: visible.getBoundingClientRect().top } : null;
    if (enabled) {
      // Start compact on purpose, then let each branch be opened explicitly.
      // Keep reading folds separate so Done restores the original view.
      const compactFolds: Record<string, boolean> = {};
      for (const [qid, question] of questions) {
        for (const partId of Object.keys(bank!.revisions[question.revisionId].parts)) compactFolds[`${moduleId}:${qid}:${partId}`] = true;
      }
      setReorderFolds(compactFolds);
    }
    setReordering(enabled);
  };
  useLayoutEffect(() => {
    const previous = anchor.current;
    anchor.current = null;
    if (!previous) return;
    const row = [...(section.current?.querySelectorAll<HTMLElement>("[data-bank-row]") ?? [])].find(row => row.dataset.bankRow === previous.id);
    if (!row) return;
    let scroller = section.current?.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const offset = row.getBoundingClientRect().top - previous.top;
    if (scroller) scroller.scrollTop += offset;
    else window.scrollBy(0, offset);
  }, [reordering, reorderFolds]);
  useEffect(() => {
    if (!reordering || dragging || renaming !== null || busy) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && performance.now() > suppressClickUntil.current) changeMode(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });
  const reorderDisabled = picking || busy || !!dragging || renaming !== null;
  const worksheetDisabled = reordering || busy || !!dragging || renaming !== null;
  useEffect(() => {
    if (!nativeToolbar) return;
    postNativeEvent("questionBankState", { open: true, moduleId, controls: {
      visible: questions.length > 0 && !activeAttempt, reordering, reorderDisabled,
      newWorksheetVisible: !picking, worksheetDisabled,
    } });
    const reorder = () => { if (!activeAttempt && !reorderDisabled) changeMode(!reordering); };
    const worksheet = () => { if (!activeAttempt && !picking && !worksheetDisabled) { setPicking(true); setSelectedQuestions(new Set()); } };
    window.addEventListener("bank-reorder", reorder);
    window.addEventListener("bank-new-worksheet", worksheet);
    return () => {
      window.removeEventListener("bank-reorder", reorder);
      window.removeEventListener("bank-new-worksheet", worksheet);
    };
  }, [nativeToolbar, moduleId, questions.length, activeAttempt, reordering, reorderDisabled, worksheetDisabled, picking]);
  const run = async (args: BankEdit) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true); setFailure("");
    // Keep the destination order on screen until the edit receipt replaces it.
    if (bank && (args.kind === "moveQuestion" || args.kind === "movePart")) {
      const optimistic = structuredClone(bank);
      // Freeze the labels from the old order before moving any rows.
      Object.entries(optimistic.questions).filter(([, question]) => !question.deleted)
        .sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
        .forEach(([, question], index) => { if (!question.title.trim()) question.title = String(index + 1); });
      const revision = args.questionId && optimistic.revisions[optimistic.questions[args.questionId].revisionId];
      const entries: [string, { order: number }][] = args.kind === "moveQuestion"
        ? Object.entries(optimistic.questions).filter(([, question]) => !question.deleted)
        : Object.entries(revision ? revision.parts : {}).filter(([, part]) => part.parentId === (revision && args.partId ? revision.parts[args.partId].parentId : undefined));
      entries.sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));
      const from = entries.findIndex(([id]) => id === (args.partId ?? args.questionId));
      if (from >= 0) { const [entry] = entries.splice(from, 1); entries.splice(args.index ?? 0, 0, entry); entries.forEach(([, item], index) => { item.order = index; }); }
      setPendingBank({ moduleId, bank: optimistic });
    }
    try {
      const receipt = await edit(args);
      if (reordering && (args.kind === "transferPart" || args.kind === "promotePart" || args.kind === "nestQuestion")) {
        // Fresh cross-question IDs start folded too; leave all existing branches alone.
        const previousIds = new Set(Object.values(bank?.revisions ?? {}).flatMap(revision => Object.keys(revision.parts)));
        const addedFolds: Record<string, boolean> = {};
        for (const [qid, question] of Object.entries(receipt.bank.questions)) {
          for (const id of Object.keys(receipt.bank.revisions[question.revisionId].parts)) {
            if (!previousIds.has(id)) addedFolds[`${moduleId}:${qid}:${id}`] = true;
          }
        }
        setReorderFolds(previous => ({ ...previous, ...addedFolds }));
      }
      if (["moveQuestion", "movePart", "reparentPart", "transferPart", "promotePart", "nestQuestion"].includes(args.kind)) setPendingBank({ moduleId, bank: receipt.bank, received: true });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      await refetch();
      setPendingBank(null);
    } finally { saving.current = false; setBusy(false); }
  };
  // Relabel a parent's direct parts in order: (a)(b)(c) ⇄ (i)(ii)(iii) ⇄ (A)(B)(C) ⇄ (1)(2)(3).
  // One rename per part; each receipt carries the revision the next edit expects.
  const relabelParts = async (questionId: string, parentId: string, style: PartStyle) => {
    if (saving.current || !bank) return;
    saving.current = true; setBusy(true); setFailure("");
    const previousTarget = target;
    try {
      let current = bank;
      const revision = current.revisions[current.questions[questionId].revisionId];
      const children = Object.entries(revision.parts).filter(([, p]) => p.parentId === parentId).sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));
      for (const [index, [partId, part]] of children.entries()) {
        const label = partStyleLabel(style, index);
        if (part.label.trim().replace(/^\((.*)\)$/, "$1") === label) continue;
        current = (await edit({ kind: "renamePart", questionId, expectedRevisionId: current.questions[questionId].revisionId, partId, label })).bank;
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      await refetch();
    } finally {
      if (previousTarget) setBankTarget({ moduleId, questionId: previousTarget.questionId, partId: previousTarget.partId });
      saving.current = false; setBusy(false);
    }
  };
  const startWorksheet = async (title: string, questionIds: string[]) => {
    if (busy || saving.current || !questionIds.length) return;
    saving.current = true;
    setBusy(true); setFailure("");
    try {
      const id = await createWorksheet(title.trim() || "Worksheet", questionIds);
      setPendingBank(null);
      setPicking(false); setSelectedQuestions(new Set()); setWorksheetTitle(""); setNamingWorksheet(false);
      setActiveAttempt({ moduleId, id });
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    finally { saving.current = false; setBusy(false); }
  };
  const confirmDeleteWorksheet = async () => {
    if (!deletingWorksheet || busy || saving.current) return;
    saving.current = true;
    setBusy(true); setFailure("");
    try {
      await deleteWorksheet(deletingWorksheet.id);
      setDeletingWorksheet(null);
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    finally { saving.current = false; setBusy(false); }
  };
  // Every question cropped from one file, one deletion at a time; each receipt carries the next revision.
  const confirmDeleteSource = async () => {
    if (!deletingSource || !bank || busy || saving.current) return;
    saving.current = true;
    setBusy(true); setFailure("");
    try {
      let current = bank;
      for (const questionId of deletingSource.ids) {
        const question = current.questions[questionId];
        if (!question || question.deleted) continue;
        current = (await edit({ kind: "deleteQuestion", questionId, expectedRevisionId: question.revisionId })).bank;
      }
      setDeletingSource(null);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      await refetch();
    } finally { saving.current = false; setBusy(false); }
  };
  if (activeAttempt?.moduleId === moduleId) {
    if (!savedBank) return <section className="space-y-3"><Button variant="ghost" onClick={() => setActiveAttempt(null)}>Back to questions</Button><p role={error ? "alert" : "status"}>{error ? `Could not load worksheet: ${error.message}` : "Loading worksheet…"}</p></section>;
    return <WorksheetAttempt key={`${moduleId}:${activeAttempt.id}`} moduleId={moduleId} attemptId={activeAttempt.id} bank={savedBank} nativeToolbar={nativeWorksheetToolbar} onBack={() => { closeWorksheet(); onCloseWorksheetReference?.(); }} />;
  }
  // All modules lists only modules with questions; the page shows one shared hint
  // when none have any. Markers let the page hide the heading and that hint by CSS.
  if (hideWhenEmpty && !error && (isLoading || !questions.length)) return <span hidden data-bank-state={isLoading ? "loading" : "empty"} />;
  const toolbar = questions.length > 0 && !nativeToolbar && !picking && <>
    {reordering
      ? <Button size="sm" variant="ghost" aria-pressed disabled={reorderDisabled} onClick={() => changeMode(false)}>Done</Button>
      : <ToolButton label="Reorder questions" disabled={reorderDisabled} onClick={() => changeMode(true)}><ArrowUpDown /></ToolButton>}
    <ToolButton label="New worksheet" disabled={worksheetDisabled} onClick={() => { setPicking(true); setSelectedQuestions(new Set()); }}><ListChecks /></ToolButton>
    <span className="sr-only" role="status">{busy ? "Saving…" : ""}</span>
  </>;
  return <DndContext sensors={sensors} measuring={{ droppable: { strategy: MeasuringStrategy.Always } }} collisionDetection={args => {
    const pointer = args.pointerCoordinates;
    const bounds = section.current?.getBoundingClientRect();
    const source = dragging ?? args.active.data.current as BankDrag;
    const clear = () => { dropBoundary.current = null; clearHover(); return []; };
    if (!pointer || !reordering || (bounds && (pointer.x < bounds.left || pointer.x > bounds.right || pointer.y < bounds.top || pointer.y > bounds.bottom))) return clear();
    // Headers express nesting intent. Whole-question block edges still reorder
    // the complete visible subtree, even when its last part is expanded.
    // Keep invalid rows in hit testing so a self/subtree hit cannot fall through.
    let nearest: { id: string; data: BankDrag; rect: { top: number; bottom: number; height: number }; distance: number } | null = null;
    for (const container of args.droppableContainers) {
      const data = container.data.current as BankDrag | undefined;
      const header = args.droppableRects.get(container.id);
      if (!data || !header || data.moduleId !== source.moduleId) continue;
      let bottom = header.bottom;
      if (!source.partId && !data.partId) {
        const end = args.droppableRects.get(data.endId) ?? header;
        const previous = dropBoundary.current;
        // Keep a generous outer edge target after opening children; only the
        // actual header's middle can nest into the question itself.
        const afterBand = previous?.id === String(container.id) && previous.edge === "after" ? 12 : 8;
        if (pointer.y >= end.bottom - afterBand) bottom = end.bottom;
      }
      const rect = { top: header.top, bottom, height: bottom - header.top };
      const distance = Math.max(rect.top - pointer.y, pointer.y - rect.bottom, 0);
      if (!nearest || distance < nearest.distance) nearest = { id: String(container.id), data, rect, distance };
    }
    if (!nearest || nearest.distance > 16) return clear();
    let { id, data } = nearest;
    const { rect } = nearest;
    if (source.questionId === data.questionId && source.subtreeIds.includes(data.rowPartId)) return clear();
    const ratio = (pointer.y - rect.top) / Math.max(rect.height, 1);
    const previous = dropBoundary.current?.id === id ? dropBoundary.current.edge : null;
    // A small dead band prevents a jitter at the middle/edge thresholds.
    let edge: DropEdge = ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
    if (previous === "inside" && ratio >= 0.19 && ratio <= 0.81) edge = "inside";
    if (previous === "before" && ratio < 0.31) edge = "before";
    if (previous === "after" && ratio > 0.69) edge = "after";
    let markerY: number | undefined;
    let between: string | undefined;
    if (edge !== "inside") {
      const siblings = args.droppableContainers.flatMap(container => {
        const sibling = container.data.current as BankDrag | undefined;
        const header = args.droppableRects.get(container.id);
        if (!sibling || !header || sibling.moduleId !== source.moduleId || sibling.group !== data.group) return [];
        const end = args.droppableRects.get(sibling.endId) ?? header;
        return [{ id: String(container.id), data: sibling, top: header.top, bottom: end.bottom }];
      }).sort((a, b) => a.data.index - b.data.index);
      const position = siblings.findIndex(sibling => sibling.id === id);
      const boundary = position + (edge === "after" ? 1 : 0);
      const left = siblings[boundary - 1];
      const right = siblings[boundary];
      if (position >= 0 && right) {
        // "After A" and "before B" are one canonical boundary: before B.
        id = right.id;
        data = right.data;
        edge = "before";
        markerY = left ? (left.bottom + right.top) / 2 - 1 : right.top - 3;
        if (left) between = `Between ${left.data.label} and ${right.data.label}`;
      } else if (position >= 0 && left) {
        id = left.id;
        data = left.data;
        edge = "after";
        markerY = left.bottom + 2;
      }
    }
    const plan = dropPlan(source, data, edge);
    if (plan && between) plan.cue = `${plan.edit.kind === "promotePart" ? "New question: " : ""}${between}`;
    dropBoundary.current = { id, edge, plan };
    if (plan?.inside && data.folded && data.childCount > 0 && pointer.y >= rect.top && pointer.y <= rect.bottom) {
      if (hoverOpen.current?.id !== id) {
        clearHover();
        hoverOpen.current = { id, timer: setTimeout(() => {
          hoverOpen.current = null;
          if (dropBoundary.current?.id !== id || !dropBoundary.current.plan?.inside) return;
          const row = [...(section.current?.querySelectorAll<HTMLElement>("[data-bank-row]") ?? [])].find(row => row.dataset.bankRow === id);
          anchor.current = row ? { id, top: row.getBoundingClientRect().top } : null;
          setReorderFolds(previous => ({ ...previous, [id]: false }));
        }, 2000) };
      }
    } else clearHover();
    return [{ id, data: { edge, plan, markerY, value: nearest.distance } }];
  }} accessibility={{ screenReaderInstructions: { draggable: "Drag a question or part over the middle of another row to make it a part. Drag a question to a question edge to reorder; a part at a question edge becomes a new question. Hold inside a folded row to expand it. Use the context menu for keyboard reordering." } }}
    onDragStart={({ active }) => { clearHover(); dropBoundary.current = null; suppressClickUntil.current = Infinity; setDragging(structuredClone(active.data.current as BankDrag)); }}
    onDragCancel={() => { clearHover(); suppressClickUntil.current = performance.now() + 500; dropBoundary.current = null; setDragging(null); }}
    onDragEnd={({ over }) => {
      const boundary = dropBoundary.current;
      const plan = over && boundary?.id === String(over.id) ? boundary.plan : null;
      clearHover();
      suppressClickUntil.current = performance.now() + 500;
      setDragging(null);
      dropBoundary.current = null;
      if (!saving.current && plan) void run(plan.edit);
    }}>
  <QuestionSheet ref={section} moduleId={moduleId} aria-label="Question bank" className={cn(questionReadingWidth, "question-bank-page", reordering && "bank-reorder-outline")}
    onClickCapture={event => { if (performance.now() < suppressClickUntil.current) { event.preventDefault(); event.stopPropagation(); } }}
    onDoubleClickCapture={event => { if (performance.now() < suppressClickUntil.current) { event.preventDefault(); event.stopPropagation(); } }}>
    {toolbar && (toolbarSlot
      ? createPortal(<div className="flex items-center gap-1">{toolbar}</div>, toolbarSlot)
      : <div className="bank-toolbar mb-3 flex h-7 min-w-0 items-center justify-end gap-1">{toolbar}</div>)}
    {picking && (() => {
      const count = questions.filter(([id]) => selectedQuestions.has(id)).length;
      const allSelected = count === questions.length;
      return <div className="bank-picking-bar sticky top-0 z-10 -mx-2 mb-4 flex min-h-10 flex-wrap items-center justify-end gap-1 bg-background px-2 py-1.5">
        <span role="status" className="mr-auto basis-56 text-sm text-muted-foreground">{count ? `${count} selected` : "Select questions for a worksheet"}</span>
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelectedQuestions(allSelected ? new Set() : new Set(questions.map(([id]) => id)))}>{allSelected ? "Clear" : "Select all"}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPicking(false); setSelectedQuestions(new Set()); }}>Cancel</Button>
          <Button size="sm" className="ml-1 rounded-full px-3.5" disabled={busy || !count} onClick={() => setNamingWorksheet(true)}>Create worksheet</Button>
        </div>
      </div>;
    })()}
    <Dialog open={namingWorksheet} onOpenChange={open => { if (!busy) setNamingWorksheet(open); }}>
      <DialogContent showCloseButton={!busy}>
        <form className="grid gap-4" onSubmit={event => {
          event.preventDefault();
          void startWorksheet(worksheetTitle, shownQuestions.filter(([id]) => selectedQuestions.has(id)).map(([id]) => id));
        }}>
          <DialogHeader>
            <DialogTitle>New worksheet</DialogTitle>
            <p className="text-sm text-muted-foreground">{(() => { const n = questions.filter(([id]) => selectedQuestions.has(id)).length; return `${n} ${n === 1 ? "question" : "questions"}`; })()}</p>
          </DialogHeader>
          <Input autoFocus disabled={busy} aria-label="Worksheet title" placeholder="Worksheet" maxLength={120} value={worksheetTitle} onChange={event => setWorksheetTitle(event.target.value)} className="h-9" />
          {failure && namingWorksheet && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setNamingWorksheet(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Starting…" : "Start"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={deletingWorksheet !== null} onOpenChange={open => { if (!open && !busy) { setDeletingWorksheet(null); setFailure(""); } }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Delete worksheet?</DialogTitle>
          <DialogDescription>“{deletingWorksheet?.title}” and its answers will be removed from every device. The questions stay. This cannot be undone.</DialogDescription>
        </DialogHeader>
        {failure && deletingWorksheet && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => { setDeletingWorksheet(null); setFailure(""); }}>Cancel</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void confirmDeleteWorksheet()}>{busy ? "Deleting…" : "Delete worksheet"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={deletingSource !== null} onOpenChange={open => { if (!open && !busy) { setDeletingSource(null); setFailure(""); } }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Delete {deletingSource?.ids.length === 1 ? "1 question" : `${deletingSource?.ids.length} questions`}?</DialogTitle>
          <DialogDescription>Every question from “{deletingSource?.name}” will be removed from every device. The file stays in Files. This cannot be undone.</DialogDescription>
        </DialogHeader>
        {failure && deletingSource && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => { setDeletingSource(null); setFailure(""); }}>Cancel</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void confirmDeleteSource()}>{busy ? "Deleting…" : "Delete questions"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {!picking && worksheets.length > 0 && <section aria-label="Worksheets" className="bank-worksheet-list @container/worksheets mb-3">
      {(showAllWorksheets ? worksheets : worksheets.slice(0, 3)).map(([id, attempt]) => {
        const score = attempt.finished && savedBank ? worksheetScore(savedBank, marks, id) : null;
        const title = attempt.title || "Worksheet";
        return <div key={id} className="flex min-h-8 items-center gap-2 text-sm @max-[20rem]/worksheets:grid @max-[20rem]/worksheets:grid-cols-[minmax(0,1fr)_auto_auto] @max-[20rem]/worksheets:gap-y-0 @max-[20rem]/worksheets:py-1">
        <p className="min-w-0 truncate font-medium" title={attempt.title || "Worksheet"}>{attempt.title || "Worksheet"}</p>
        <p className="shrink-0 text-xs tabular-nums text-muted-foreground @max-[20rem]/worksheets:col-start-1 @max-[20rem]/worksheets:row-start-2">{attempt.questions.length} {attempt.questions.length === 1 ? "question" : "questions"}</p>
        <span className="ml-auto flex shrink-0 items-center gap-1 @max-[20rem]/worksheets:col-start-2 @max-[20rem]/worksheets:row-start-1 @max-[20rem]/worksheets:row-span-2">
          {score && !score.unmarked && <span className="font-medium tabular-nums">{score.label}</span>}
          <button type="button" className="rounded-sm px-1 py-1 font-medium text-control-accent hover:underline" onClick={() => setActiveAttempt({ moduleId, id })}>{!score ? "Resume" : score.unmarked ? "Mark" : "Review"}<span className="sr-only"> {attempt.title || "worksheet"}</span></button>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="shrink-0 text-muted-foreground @max-[20rem]/worksheets:col-start-3 @max-[20rem]/worksheets:row-start-1 @max-[20rem]/worksheets:row-span-2" aria-label={`Actions for ${attempt.title || "Worksheet"}`} />}><Ellipsis /></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!!score?.lost.length && <DropdownMenuItem disabled={busy} onClick={() => void startWorksheet(`Practice: ${title}`.slice(0, 120), score.lost)}><RotateCcw />Practise lost marks</DropdownMenuItem>}
            <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => { setFailure(""); setDeletingWorksheet({ id, title }); }}><Trash2 />Delete worksheet</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>;
      })}
      {worksheets.length > 3 && <button type="button" className="min-h-7 rounded-sm text-xs text-muted-foreground hover:text-foreground hover:underline" aria-expanded={showAllWorksheets} onClick={() => setShowAllWorksheets(open => !open)}>{showAllWorksheets ? "Show fewer" : `Show all ${worksheets.length} worksheets`}</button>}
    </section>}
    {((failure && !deletingWorksheet && !deletingSource) || error) && <p role="alert" className="mb-4 text-sm text-destructive">{failure || error?.message}</p>}
    {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
    {!isLoading && !questions.length && <p className="text-sm text-muted-foreground">Open a PDF and choose <span className="text-foreground">Crop question</span> to add questions.</p>}
    <div className="bank-question-list space-y-2">{shownQuestions.map(([qid, question]) => {
      const index = questionOrder.get(qid) ?? 0;
      const revision = bank!.revisions[question.revisionId];
      const source = questionSource(revision);
      const group = reordering ? undefined : questionsBySource.get(source);
      const foldKey = !reordering && source ? fileFoldKey(moduleId, source) : undefined;
      const fileFolded = !!foldKey && !!folds[foldKey];
      let header: React.ReactNode;
      if (group && group[0]?.[0] === qid) {
        const headingClass = "flex min-h-8 min-w-0 items-center gap-1 text-sm font-medium text-foreground";
        if (foldKey && source) {
          const sourceName = sourceNames.get(source);
          const name = sourceName ?? missingSource;
          header = <div className="bank-file-heading flex items-center justify-between gap-2">
            <h3 aria-label={name} className={headingClass}>
              <button type="button" aria-label={`${fileFolded ? "Expand" : "Fold"} ${name}`} aria-expanded={!fileFolded} className="flex min-h-8 min-w-0 items-center gap-1 hover:underline" onClick={() => toggle(foldKey)}>
                <ChevronRight size={14} className={cn("bank-file-chevron w-4 shrink-0", !fileFolded && "rotate-90")} />
                <FileText size={14} className="shrink-0" />
                <span className="min-w-0 truncate" title={name}>{name}</span>
              </button>
            </h3>
            {!picking && <ToolButton label={`Create worksheet from ${name}`} disabled={worksheetDisabled} className="ml-auto shrink-0" onClick={() => {
              const title = Array.from((sourceName ?? "").replace(/\.pdf$/i, "").trim()).slice(0, 120).join("");
              void startWorksheet(title, group.map(([id]) => id));
            }}><FilePlus2 /></ToolButton>}
            {!picking && <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="-ml-2 shrink-0 text-muted-foreground" aria-label={`Actions for ${name}`} />}><Ellipsis /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => { setFailure(""); setDeletingSource({ name, ids: group.map(([id]) => id) }); }}><Trash2 />Delete questions from this file</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
          </div>;
        } else if (questionsBySource.size > 1) {
          header = <h3 className={cn("bank-file-heading", headingClass)}><FileText size={14} className="shrink-0" />No source file</h3>;
        }
      }
      if (fileFolded) return header ? <Fragment key={qid}>{header}</Fragment> : null;
      const label = questionLabel(question.title, index + 1);
      const outline = partOutline(revision, label);
      const seams = reordering ? null : questionCropSeams(revision, outline, id => !!visibleFolds[`${moduleId}:${qid}:${id}`]);
      return <Fragment key={qid}>{header}<article data-question-id={qid} aria-label={`Question ${label}`} className={cn("group/question last:pb-0", !reordering && !visibleFolds[`${moduleId}:${qid}:${revision.rootPartId}`] && "pb-4")}>
        {outline.map((part, position) => {
          const ancestors: typeof outline = [];
          for (const preceding of outline.slice(0, position)) { ancestors[preceding.depth] = preceding; ancestors.length = preceding.depth + 1; }
          if (ancestors.slice(0, part.depth).some(parent => visibleFolds[`${moduleId}:${qid}:${parent.id}`])) return null;
          const key = `${moduleId}:${qid}:${part.id}`; const folded = !!visibleFolds[key];
          const descendants = outline.slice(position + 1); const end = descendants.findIndex(child => child.depth <= part.depth);
          const subtree = descendants.slice(0, end < 0 ? undefined : end); const parts = subtree.filter(child => child.depth === part.depth + 1).length;
          const visibleSubtree = subtree.filter((child, offset) => {
            if (folded) return false;
            const parents = [part];
            for (const preceding of subtree.slice(0, offset)) { parents[preceding.depth - part.depth] = preceding; parents.length = preceding.depth - part.depth + 1; }
            return !parents.slice(0, child.depth - part.depth).some(parent => visibleFolds[`${moduleId}:${qid}:${parent.id}`]);
          });
          const root = part.depth === 0; const current = target?.questionId === qid && target.partId === part.id;
          const parentId = revision.parts[part.id].parentId;
          const siblings = root ? [] : Object.entries(revision.parts).filter(([, p]) => p.parentId === parentId).sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));
          const place = siblings.findIndex(([id]) => id === part.id);
          const cropIds = revision.parts[part.id].cropIds; const foldable = subtree.length > 0 || (!reordering && cropIds.length > 0);
          const layout = questionReadingLayout(part.depth, folded, cropIds.length > 0 || parts > 0 || !root, reordering);
          const draggedSubtree = dragging?.questionId === qid && (!dragging.partId || dragging.partId === part.id || ancestors.slice(0, part.depth).some(parent => parent.id === dragging.partId));
          const rowIndex = root ? index : place; const rowCount = root ? questions.length : siblings.length;
          const pin = { questionId: qid, expectedRevisionId: question.revisionId };
          const move = (to: number) => void run({ kind: root ? "moveQuestion" : "movePart", ...pin, partId: root ? undefined : part.id, index: to });
          const rowActions: RowAction[] = [
            { label: root ? "Rename question" : "Rename part", icon: <Pencil />, disabled: busy, run: () => setRenaming(key) },
            ...(parts > 0 ? PART_STYLES.filter(({ style }) => style !== partStyleOf(revision, part.id)).map(({ style, example }) => (
              { partStyle: style, label: `Label parts ${example}`, icon: <ListOrdered />, disabled: busy, run: () => void relabelParts(qid, part.id, style) })) : []),
            { label: "Move up", icon: <ArrowUp />, disabled: busy || rowIndex === 0, run: () => move(rowIndex - 1) },
            { label: "Move down", icon: <ArrowDown />, disabled: busy || rowIndex === rowCount - 1, run: () => move(rowIndex + 1) },
            ...(root ? [{ label: "Add to Todo", icon: <ListTodo />, run: () => addToTodo(qid, label) }] : []),
            { label: root ? "Delete question" : "Delete part", icon: <Trash2 />, disabled: busy, destructive: true,
              run: () => void run({ kind: root ? "deleteQuestion" : "deletePart", ...pin, partId: root ? undefined : part.id }) },
          ];
          return <div key={part.id} style={{ marginLeft: layout.marginLeft }} className={cn(layout.partClass, draggedSubtree && "opacity-40")}>
            <BankRow id={key} disabled={!reordering || busy || renaming !== null} data={{ moduleId, rowPartId: part.id, parentId, subtreeIds: [part.id, ...subtree.map(child => child.id)], folded, childCount: parts, nextChildLabel: nextPartLabel(revision, part.id), group: root ? `${moduleId}:questions` : `${qid}:${parentId}`, label: `Question ${part.label}`, index: rowIndex, ...pin, partId: root ? undefined : part.id, endId: `${moduleId}:${qid}:${visibleSubtree[visibleSubtree.length - 1]?.id ?? part.id}`, preview: [part, ...visibleSubtree].map(item => ({ label: item.depth === 0 ? `Question ${label}` : own(revision.parts[item.id].label), depth: item.depth - part.depth })) }} actions={rowActions} labels={IS_IPAD && parts > 0 ? { current: partStyleOf(revision, part.id), change: style => void relabelParts(qid, part.id, style) } : undefined}>
              {root && picking && <input type="checkbox" aria-label={`Select question ${label}`} checked={selectedQuestions.has(qid)} disabled={busy} className="mt-1.5 h-4 w-4 shrink-0 accent-[var(--primary)]" onChange={event => { const checked = event.target.checked; setSelectedQuestions(previous => { const next = new Set(previous); if (checked) next.add(qid); else next.delete(qid); return next; }); }} />}
              <span className="bank-disclosure flex h-7 w-4 shrink-0 items-center justify-center">{foldable && <button type="button" aria-label={`${folded ? "Expand" : "Fold"} ${part.label}`} title={reordering ? `${folded ? "Show" : "Hide"} ${parts} ${parts === 1 ? "part" : "parts"}` : undefined} aria-expanded={!folded} disabled={!!dragging} className="text-muted-foreground hover:text-foreground" onClick={() => toggle(key)}><ChevronRight size={14} className={folded ? "" : "rotate-90"} /></button>}</span>
              <EditableLabel editing={renaming === key} renameTitle={root ? "Rename question" : "Rename part"} value={root ? label : own(revision.parts[part.id].label)} onStart={() => { if (!busy && !dragging) setRenaming(key); }} onCancel={() => setRenaming(null)}
                onSave={text => { setRenaming(null); const trimmed = text.trim(); const pin = { questionId: qid, expectedRevisionId: question.revisionId };
                  if (root) { if (trimmed && trimmed !== label) void run({ kind: "renameQuestion", ...pin, title: trimmed }); }
                  else if (trimmed && trimmed !== own(revision.parts[part.id].label)) void run({ kind: "renamePart", ...pin, partId: part.id, label: trimmed }); }}
                aria-label={`Add next crops to ${part.label}`} aria-pressed={current} className={cn(layout.labelClass, "-mx-1 rounded-sm px-1", choosingCrop && current && "bg-primary/20 text-foreground")} onClick={() => setBankTarget({ moduleId, questionId: qid, partId: part.id })}>{root ? label : own(revision.parts[part.id].label)}</EditableLabel>
              {parts > 0 && (reordering || folded) && <button type="button" disabled={!!dragging} aria-label={`${folded ? "Show" : "Hide"} parts of ${part.label}`} aria-expanded={!folded} className={questionPartCountClass} onClick={() => toggle(key)}>{parts} {parts === 1 ? "part" : "parts"}</button>}
            </BankRow>
            <div className={layout.contentClass}>
              {!reordering && !folded && cropIds.map((cid, cropIndex) => {
                const crop = revision.crops[cid];
                if (!crop) return <p key={cid} role="alert" className="question-sheet-note">A question crop is unavailable.</p>;
                const file = sourceNames.get(crop.sourcePdfFileId);
                const sourceAction = file ? `Open ${file}` : missingSource;
                const pin = { questionId: qid, partId: part.id, expectedRevisionId: question.revisionId, cropId: cid };
                return <BankCrop key={`${cid}:${crop.assetId}`} moduleId={moduleId} crop={crop} alt={`Question ${part.label}, crop ${cropIndex + 1}`} seam={seams?.get(cid)} disabled={busy} onTrim={async replacement => {
                  setBusy(true);
                  try { await edit({ kind: "replaceCrop", ...pin, crop: replacement }); }
                  catch (error) { await refetch(); throw error; }
                  finally { setBusy(false); }
                }}>
                    <DropdownMenuItem disabled={!file} aria-label={`${sourceAction}, page ${crop.pageIndex + 1}`} onClick={() => { requestPdfPage(crop.sourcePdfFileId, crop.pageIndex + 1); if (onOpenSource) onOpenSource(crop.sourcePdfFileId); else updatePdfPane(moduleId, { open: true, active: crop.sourcePdfFileId }); }}><FileText /><span className="min-w-0 truncate" title={sourceAction}>{sourceAction}</span><span className="ml-auto shrink-0">page {crop.pageIndex + 1}</span></DropdownMenuItem>
                    {cropIds.length > 1 && <>
                      <DropdownMenuItem disabled={busy || cropIndex === 0} onClick={() => void run({ kind: "reorderCrop", ...pin, index: cropIndex - 1 })}><ArrowUp />Move up</DropdownMenuItem>
                      <DropdownMenuItem disabled={busy || cropIndex === cropIds.length - 1} onClick={() => void run({ kind: "reorderCrop", ...pin, index: cropIndex + 1 })}><ArrowDown />Move down</DropdownMenuItem>
                    </>}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => void run({ kind: "removeCrop", ...pin })}><Trash2 />Remove crop</DropdownMenuItem>
                </BankCrop>;
              })}
              {!reordering && !folded && !cropIds.length && !root && <p className="question-sheet-note">No crops yet</p>}
            </div>
          </div>;
        })}
      </article></Fragment>;
    })}</div>
  </QuestionSheet>
  {createPortal(<DragOverlay dropAnimation={null}>{dragging && <div className="bank-drag-preview w-fit max-w-72 rounded-md bg-popover px-3 py-2 text-sm font-semibold text-popover-foreground shadow-md" aria-hidden="true">{dragging.preview.slice(0, 4).map((part, index) => <div key={index} className="truncate leading-6" style={{ paddingLeft: part.depth * 16 }}>{part.label}</div>)}{dragging.preview.length > 4 && <div className="leading-6 font-normal text-muted-foreground">+{dragging.preview.length - 4} more parts</div>}</div>}</DragOverlay>, document.body)}
  </DndContext>;
}

