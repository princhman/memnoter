import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useBank, useBankEdit, type Bank, type BankEdit } from "@/lib/question-bank";
import { detectPdfQuestions, type Detection, type DetectedCrop } from "@/lib/question-detect-pdf";
import type { DraftNode } from "@/lib/question-detect-draft";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

type Row = { node: DraftNode; name: string; depth: number; ancestors: string[] };

function rows(questions: DraftNode[]) {
  const result: Row[] = [];
  const visit = (node: DraftNode, name: string, depth: number, ancestors: string[]) => {
    result.push({ node, name, depth, ancestors });
    for (const child of node.children) visit(child, `${name}(${child.label})`, depth + 1, [...ancestors, node.id]);
  };
  for (const question of questions) visit(question, question.label, 0, []);
  return result;
}

/** The questions found in a PDF, as a draft to untick from and add to the module's bank. */
export function QuestionDetectDialog({ pdf, moduleId, documentId, onClose }: { pdf: PDFDocumentProxy; moduleId: string; documentId: string; onClose: () => void }) {
  const query = useBank(moduleId, true); const edit = useBankEdit(moduleId);
  const [reading, setReading] = useState({ page: 1, of: pdf.numPages });
  const [found, setFound] = useState<Detection | null>(null);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<{ done: number; of: number } | null>(null);
  const [error, setError] = useState("");
  // What is already saved, so trying again after a failure adds nothing twice.
  const saved = useRef(new Map<string, { questionId: string; partId: string; crops: number }>());
  const bank = useRef<Bank | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let urls: string[] = [];
    detectPdfQuestions(pdf, controller.signal, (page, of) => setReading({ page, of })).then(result => {
      urls = [...result.crops.values()].flatMap(crops => crops.map(crop => crop.url));
      if (controller.signal.aborted) urls.forEach(URL.revokeObjectURL);
      else setFound(result);
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e)); });
    return () => { controller.abort(); urls.forEach(URL.revokeObjectURL); };
  }, [pdf]);

  const list = found ? rows(found.questions) : [];
  const chosen = list.filter(row => !unticked.has(row.node.id));
  const count = chosen.filter(row => !row.depth).length;

  // Unticking takes the parts inside along; ticking a part brings back what holds it.
  const tick = (row: Row, ticked: boolean) => setUnticked(previous => {
    const next = new Set(previous);
    const inside = list.filter(other => other.ancestors.includes(row.node.id)).map(other => other.node.id);
    if (ticked) for (const id of [row.node.id, ...row.ancestors, ...inside]) next.delete(id);
    else for (const id of [row.node.id, ...inside]) next.add(id);
    return next;
  });

  const add = async () => {
    if (!found || adding) return;
    setError(""); setAdding({ done: 0, of: count });
    const apply = async (change: BankEdit) => {
      const receipt = await edit(change);
      bank.current = receipt.bank;
      return receipt;
    };
    const cropInput = async ({ blob, url: _, ...crop }: DetectedCrop) => ({ ...crop, sourcePdfFileId: documentId, bytes: [...new Uint8Array(await blob.arrayBuffer())] });
    const pin = (questionId: string) => ({ questionId, expectedRevisionId: bank.current!.questions[questionId].revisionId });
    try {
      let done = 0;
      for (const { node, depth, ancestors } of chosen) {
        const crops = found.crops.get(node.id) ?? [];
        let entry = saved.current.get(node.id);
        if (!entry) {
          const crop = crops[0] && await cropInput(crops[0]);
          const parent = depth ? saved.current.get(ancestors[ancestors.length - 1])! : null;
          const receipt = await apply(parent
            ? { kind: "newPart", ...pin(parent.questionId), partId: parent.partId, label: node.label, crop }
            : { kind: "newQuestion", title: node.label, crop });
          saved.current.set(node.id, entry = { questionId: receipt.questionId, partId: receipt.partId, crops: crop ? 1 : 0 });
        }
        while (entry.crops < crops.length) {
          await apply({ kind: "addCrop", ...pin(entry.questionId), partId: entry.partId, crop: await cropInput(crops[entry.crops]) });
          entry.crops++;
        }
        if (!depth) setAdding({ done: ++done, of: count });
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setAdding(null);
      bank.current = (await query.refetch()).data ?? bank.current;
    }
  };

  const skipped = found?.skipped ?? 0;
  return <Dialog open onOpenChange={open => { if (!open && !adding) onClose(); }}>
    <DialogContent showCloseButton={false} className="flex h-[85dvh] flex-col overflow-hidden sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Detected questions</DialogTitle>
        {skipped > 0 && <DialogDescription>{skipped === 1 ? "1 page without readable text was skipped." : `${skipped} pages without readable text were skipped.`}</DialogDescription>}
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!found && !error && <p role="status" className="text-muted-foreground">Reading page {reading.page} of {reading.of}…</p>}
        {found && !list.length && <p className="text-muted-foreground">No questions found. Crop them by hand instead.</p>}
        <ul className="grid gap-3">
          {list.map(row => {
            const ticked = !unticked.has(row.node.id);
            return <li key={row.node.id} style={{ paddingInlineStart: Math.min(row.depth * 20, 80) }}>
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={ticked} disabled={!!adding} onChange={event => tick(row, event.target.checked)} />
                {row.depth ? row.name : /^\d/.test(row.name) ? `Question ${row.name}` : row.name}
              </label>
              {(found!.crops.get(row.node.id) ?? []).map(crop => <img key={crop.url} src={crop.url} width={crop.pixelSize[0]} height={crop.pixelSize[1]} alt={`Crop of ${row.name}, page ${crop.pageIndex + 1}`}
                className={`question-sheet-image mt-1.5 ml-6 h-auto max-h-56 w-auto max-w-[calc(100%-1.5rem)] rounded bg-white ${ticked ? "" : "opacity-40"}`} />)}
            </li>;
          })}
        </ul>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" disabled={!!adding} onClick={onClose}>Cancel</Button>
        <Button disabled={!count || !!adding || query.isLoading || !!query.error} onClick={() => void add()}>
          {adding ? <span role="status">Adding {Math.min(adding.done + 1, adding.of)} of {adding.of}…</span> : found ? `Add ${count} ${count === 1 ? "question" : "questions"}` : "Add questions"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
