import { useLayoutEffect, useRef, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import { questionLabel, questionSource, nextQuestionLabel, setBankTarget, useBankTarget, nextPartLabel, partOutline, useBank, useBankEdit, type Bank, type CropDraft, type BankEdit } from "@/lib/question-bank";
import { useDocuments } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { isNativeHost } from "@/lib/backend";
import { MiddleTruncate } from "./middle-truncate";
import { Kbd } from "./ui/kbd";

type Choice = { key: string; label: string; edit: Omit<Exclude<BankEdit, { kind: "nestQuestion" }>, "crop"> };

// What the crop can become, worded from where the user is in the worksheet:
// the next question, the next part at the current level, a sub-part of the
// current part, or more of the current question/part.
function choices(bank: Bank | null | undefined, target: { questionId: string; partId: string } | null, sourcePdfFileId: string, picked: boolean): Choice[] {
  const live = Object.entries(bank?.questions ?? {}).filter(([, q]) => !q.deleted).sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));
  const result: Choice[] = [{ key: "q", label: `Question ${nextQuestionLabel(bank, sourcePdfFileId)}`, edit: { kind: "newQuestion" } }];
  const index = target ? live.findIndex(([id]) => id === target.questionId) : -1;
  if (!bank || index < 0) return result;
  const question = live[index][1]; const revision = bank.revisions[question.revisionId];
  // A target left over from another PDF is no suggestion for this one, unless the user just picked it.
  if (!picked && questionSource(revision) !== sourcePdfFileId) return result;
  const part = revision.parts[target!.partId];
  if (!part) return result;
  const outline = partOutline(revision, questionLabel(live[index][1].title, index + 1));
  const name = (id: string) => outline.find(p => p.id === id)?.label ?? "";
  const pin = { questionId: target!.questionId, expectedRevisionId: question.revisionId };
  const siblingParent = part.parentId ?? target!.partId;
  const sibling = nextPartLabel(revision, siblingParent);
  result.push({ key: "p", label: `Part ${name(siblingParent)}(${sibling})`, edit: { kind: "newPart", ...pin, partId: siblingParent, label: sibling } });
  if (part.parentId) {
    const child = nextPartLabel(revision, target!.partId);
    result.push({ key: "s", label: `Sub-part ${name(target!.partId)}(${child})`, edit: { kind: "newPart", ...pin, partId: target!.partId, label: child } });
  }
  result.push({ key: "a", label: `Add to ${name(target!.partId)}`, edit: { kind: "addCrop", ...pin, partId: target!.partId } });
  return result;
}

// Every question and part, named as the bank names them, to pick a target from.
function targets(bank: Bank | null | undefined) {
  if (!bank) return [];
  return Object.entries(bank.questions).filter(([, q]) => !q.deleted).sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
    .flatMap(([questionId, question], index) => {
      const revision = bank.revisions[question.revisionId];
      const source = questionSource(revision);
      return partOutline(revision, questionLabel(question.title, index + 1))
        .map(part => ({ questionId, partId: part.id, label: part.label, depth: part.depth, source }));
    });
}

export function QuestionCropDialog({ moduleId, draft, onClose, onSaved }: { moduleId: string; draft: CropDraft; onClose: () => void; onSaved?: () => void }) {
  const query = useBank(moduleId, true); const edit = useBankEdit(moduleId);
  const bar = useRef<HTMLElement>(null);
  const target = useBankTarget(moduleId, query.data);
  const { data: allDocuments = [] } = useDocuments(moduleId);
  const documents = allDocuments.filter(doc => doc.kind === "pdf");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const options = choices(query.data, target, draft.sourcePdfFileId, picked);
  const list = targets(query.data);
  const selected = target && list.find(item => item.partId === target.partId && item.questionId === target.questionId);
  const sourceName = (source: string | undefined) => source ? documentName(documents.find(doc => doc.id === source)?.name ?? "Deleted file") : "No source file";
  // A question from another PDF is only a target when picked here; otherwise the picker just offers one.
  const targetName = selected && (picked || selected.source === draft.sourcePdfFileId) ? selected.label : undefined;
  const save = async (choice: Choice) => {
    if (busy || query.isLoading || query.error) return;
    setBusy(true); setError("");
    try {
      const bytes = [...new Uint8Array(await draft.blob.arrayBuffer())];
      const crop = { sourcePdfFileId: draft.sourcePdfFileId, pageIndex: draft.pageIndex, rect: draft.rect, rotation: draft.rotation, pixelSize: draft.pixelSize, bytes };
      await edit({ ...choice.edit, crop }); onClose(); onSaved?.();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); await query.refetch(); }
    finally { setBusy(false); }
  };
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement | null)?.closest("input, textarea, [contenteditable=true]")) return;
      if (event.key === "Escape") { event.preventDefault(); if (busy) return; if (picking) setPicking(false); else onClose(); return; }
      if (picking) return;
      const choice = options.find(o => o.key === event.key.toLowerCase());
      if (choice) { event.preventDefault(); void save(choice); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  return <section ref={bar} role="dialog" aria-label="Add crop to question bank" className="question-crop-bar absolute inset-x-3 bottom-3 z-40 mx-auto @container/crop flex max-h-[calc(100%-1.5rem)] max-w-3xl flex-wrap items-center gap-3 overflow-y-auto overscroll-contain rounded-xl floating-surface bg-popover p-2 text-popover-foreground shadow-lg">
    <img src={draft.url} alt="Selected crop" className="question-sheet-image h-12 w-16 shrink-0 rounded bg-white object-contain" />
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 @max-[22rem]/crop:order-last @max-[22rem]/crop:basis-full">
      {list.length > 0 && <DropdownMenu open={picking} onOpenChange={setPicking} modal={false}>
        <DropdownMenuTrigger disabled={busy} render={<Button size="xs" variant="outline" className="max-w-full" />} aria-label={targetName ? `Target ${targetName}, change` : "Choose a question to add to"}>
          {targetName ? <MiddleTruncate text={targetName} /> : <span className="truncate text-muted-foreground">Add to…</span>}
          <ChevronsUpDown className="size-3 opacity-60" />
        </DropdownMenuTrigger>
        <DropdownMenuContent anchor={bar} side="top" align="center" aria-labelledby={undefined} aria-label="Choose where crops go" className="question-crop-target-menu max-h-[min(14rem,var(--available-height))] data-open:animate-none data-closed:animate-none">
          {list.map(item => <DropdownMenuItem key={`${item.questionId}:${item.partId}`} style={{ paddingInlineStart: item.depth ? Math.min(6 + item.depth * 12, 72) : undefined }} aria-current={!!targetName && item === selected} className="group/crop-target justify-between aria-[current=true]:bg-accent aria-[current=true]:text-accent-foreground" onClick={() => { setBankTarget({ moduleId, questionId: item.questionId, partId: item.partId }); setPicked(true); }}>
            <span className="min-w-0 truncate">{item.label}</span>
            {item.depth === 0 && <span className="min-w-0 truncate text-xs font-normal text-muted-foreground group-focus/crop-target:text-accent-foreground group-data-highlighted/crop-target:text-accent-foreground group-aria-[current=true]/crop-target:text-accent-foreground">{sourceName(item.source)}</span>}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>}
      {options.map(choice => (
        <Button key={choice.key} aria-label={choice.label} size="xs" className="max-w-full" variant={choice.key === "a" ? "secondary" : "ghost"}
          disabled={busy || query.isLoading || !!query.error} onClick={() => void save(choice)}>
          <MiddleTruncate text={choice.label} />
          {!isNativeHost() && <Kbd>{choice.key.toUpperCase()}</Kbd>}
        </Button>
      ))}
      {(error || query.error) && <p role="alert" className="w-full px-2 text-xs text-destructive [overflow-wrap:anywhere]">{error || query.error?.message}</p>}
    </div>
    <Button size="xs" variant="ghost" className="text-muted-foreground @max-[22rem]/crop:ml-auto" disabled={busy} onClick={onClose}>
      {busy ? <span role="status">Saving…</span> : <>Discard{!isNativeHost() && <Kbd>Esc</Kbd>}</>}
    </Button>
  </section>;
}
