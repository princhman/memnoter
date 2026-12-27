import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useBank, useBankEdit, type Bank, type BankEdit } from "@/lib/question-bank";
import { detectPdfQuestions, type Detection, type DetectedCrop } from "@/lib/question-detect-pdf";
import type { DraftNode } from "@/lib/question-detect-draft";
import { Crop, Trash2 } from "lucide-react";
import { cropPdfCanvas } from "@/lib/pdf-quote";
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

type Rect = [number, number, number, number];

/** The crop's page, to drag a new box on. The box is in page fractions, as detection makes them. */
function Recrop({ pdf, crop, name, onCancel, onSave }: { pdf: PDFDocumentProxy; crop: DetectedCrop; name: string; onCancel: () => void; onSave: (crop: DetectedCrop) => void }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  const [rect, setRect] = useState<Rect>(crop.rect);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // What a drag changes: the box's edges named here, all four to move it, or a new box from an empty spot.
  const drag = useRef<{ edges: string; from: [number, number]; rect: Rect } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const page = await pdf.getPage(crop.pageIndex + 1);
      const viewport = page.getViewport({ scale: Math.min(2, 1600 / page.getViewport({ scale: 1 }).width) });
      const element = document.createElement("canvas");
      element.width = Math.ceil(viewport.width); element.height = Math.ceil(viewport.height);
      element.className = "block h-auto w-full rounded bg-white";
      await page.render({ canvas: element, viewport }).promise;
      if (cancelled) return;
      canvas.current = element;
      holder.current?.prepend(element);
      setReady(true);
      requestAnimationFrame(() => box.current?.scrollIntoView({ block: "center" }));
    })().catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; canvas.current?.remove(); };
  }, [pdf, crop.pageIndex]);

  const point = (event: React.PointerEvent): [number, number] => {
    const box = holder.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))];
  };
  const begin = (edges: string) => (event: React.PointerEvent) => {
    if (!ready || event.button !== 0) return;
    event.stopPropagation();
    holder.current!.setPointerCapture(event.pointerId);
    drag.current = { edges, from: point(event), rect };
  };
  const move = (event: React.PointerEvent) => {
    const current = drag.current;
    if (!current) return;
    const [x, y] = point(event), [fx, fy] = current.from, [l, t, w, h] = current.rect;
    if (current.edges === "new") {
      // A click alone keeps the box; only a real drag starts a new one.
      if (Math.abs(x - fx) < 0.01 && Math.abs(y - fy) < 0.01) return;
      setRect([Math.min(x, fx), Math.min(y, fy), Math.abs(x - fx), Math.abs(y - fy)]);
      return;
    }
    const dx = x - fx, dy = y - fy;
    if (current.edges === "move") {
      setRect([Math.min(1 - w, Math.max(0, l + dx)), Math.min(1 - h, Math.max(0, t + dy)), w, h]);
      return;
    }
    let left = l, top = t, right = l + w, bottom = t + h;
    if (current.edges.includes("l")) left = Math.min(right - 0.01, Math.max(0, l + dx));
    if (current.edges.includes("r")) right = Math.max(left + 0.01, Math.min(1, l + w + dx));
    if (current.edges.includes("t")) top = Math.min(bottom - 0.005, Math.max(0, t + dy));
    if (current.edges.includes("b")) bottom = Math.max(top + 0.005, Math.min(1, t + h + dy));
    setRect([left, top, right - left, bottom - top]);
  };
  const handles: [string, string, string][] = [
    ["tl", "-left-1.5 -top-1.5 cursor-nwse-resize", "size-3"], ["tr", "-right-1.5 -top-1.5 cursor-nesw-resize", "size-3"],
    ["bl", "-left-1.5 -bottom-1.5 cursor-nesw-resize", "size-3"], ["br", "-right-1.5 -bottom-1.5 cursor-nwse-resize", "size-3"],
    ["t", "left-1/2 -top-1.5 -translate-x-1/2 cursor-ns-resize", "h-3 w-6"], ["b", "left-1/2 -bottom-1.5 -translate-x-1/2 cursor-ns-resize", "h-3 w-6"],
    ["l", "-left-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize", "h-6 w-3"], ["r", "-right-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize", "h-6 w-3"],
  ];
  const save = async () => {
    if (!canvas.current) return;
    setSaving(true); setError("");
    try {
      const region = { x: rect[0], y: rect[1], width: rect[2], height: rect[3] };
      const blob = await cropPdfCanvas(canvas.current, region);
      const header = new DataView(await blob.arrayBuffer());
      onSave({ ...crop, rect, blob, url: URL.createObjectURL(blob), pixelSize: [header.getUint32(16), header.getUint32(20)] });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setSaving(false); }
  };
  const big = rect[2] > 0.01 && rect[3] > 0.005;
  return <div className="flex min-h-0 flex-1 flex-col gap-3">
    <p className="text-sm text-muted-foreground">Drag the edges or corners to resize the crop of {name}, or drag inside it to move it.</p>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div ref={holder} className="relative cursor-crosshair touch-none select-none"
        onPointerDown={begin("new")} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        {!ready && !error && <p role="status" className="text-muted-foreground">Loading page…</p>}
        {ready && <div ref={box} aria-hidden onPointerDown={begin("move")} className="absolute cursor-move border-2 border-primary bg-primary/10"
          style={{ left: `${rect[0] * 100}%`, top: `${rect[1] * 100}%`, width: `${rect[2] * 100}%`, height: `${rect[3] * 100}%` }}>
          {handles.map(([edges, place, size]) => <span key={edges} onPointerDown={begin(edges)}
            className={`absolute ${place} ${size} rounded-sm border-2 border-primary bg-background`} />)}
        </div>}
      </div>
    </div>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
      <Button disabled={!ready || !big || saving} onClick={() => void save()}>Use this crop</Button>
    </div>
  </div>;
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
  // Crops the reader removed or redrew, by question; the rest are as detected.
  const [cropEdits, setCropEdits] = useState<ReadonlyMap<string, DetectedCrop[]>>(new Map());
  const [recropping, setRecropping] = useState<{ id: string; index: number; name: string } | null>(null);
  const madeUrls = useRef<string[]>([]);
  useEffect(() => () => madeUrls.current.forEach(URL.revokeObjectURL), []);
  const cropsOf = (id: string) => cropEdits.get(id) ?? found?.crops.get(id) ?? [];
  const setCrops = (id: string, crops: DetectedCrop[]) => setCropEdits(previous => new Map(previous).set(id, crops));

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
        const crops = cropsOf(node.id);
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
      {recropping && found && <Recrop pdf={pdf} crop={cropsOf(recropping.id)[recropping.index]} name={recropping.name} onCancel={() => setRecropping(null)}
        onSave={crop => {
          madeUrls.current.push(crop.url);
          const crops = [...cropsOf(recropping.id)]; crops[recropping.index] = crop;
          setCrops(recropping.id, crops); setRecropping(null);
        }} />}
      <div hidden={!!recropping} className="min-h-0 flex-1 overflow-y-auto">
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
              {cropsOf(row.node.id).map((crop, index, crops) => <div key={crop.url} className="group/crop relative mt-1.5 ml-6 w-fit max-w-[calc(100%-1.5rem)]">
                <img src={crop.url} width={crop.pixelSize[0]} height={crop.pixelSize[1]} alt={`Crop of ${row.name}, page ${crop.pageIndex + 1}`}
                  className={`question-sheet-image block h-auto max-h-56 w-auto max-w-full rounded bg-white ${ticked ? "" : "opacity-40"}`} />
                {!adding && <span className="absolute top-1 right-1 flex gap-1 opacity-0 transition-opacity group-hover/crop:opacity-100 group-focus-within/crop:opacity-100">
                  <Button size="icon-sm" variant="secondary" aria-label={`Recrop ${row.name}`} title="Recrop from the page"
                    onClick={() => setRecropping({ id: row.node.id, index, name: row.name })}><Crop /></Button>
                  <Button size="icon-sm" variant="secondary" aria-label={`Remove crop of ${row.name}`} title="Remove this crop"
                    onClick={() => setCrops(row.node.id, crops.filter((_, other) => other !== index))}><Trash2 /></Button>
                </span>}
              </div>)}
            </li>;
          })}
        </ul>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <DialogFooter hidden={!!recropping}>
        <Button variant="ghost" disabled={!!adding} onClick={onClose}>Cancel</Button>
        <Button disabled={!count || !!adding || query.isLoading || !!query.error} onClick={() => void add()}>
          {adding ? <span role="status">Adding {Math.min(adding.done + 1, adding.of)} of {adding.of}…</span> : found ? `Add ${count} ${count === 1 ? "question" : "questions"}` : "Add questions"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
