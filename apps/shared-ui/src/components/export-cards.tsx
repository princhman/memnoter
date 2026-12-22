import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useModules } from "@/lib/modules";
import {
  onCardExportRequest, saveCardExport, type CardExportOptions, type CardExportProgress,
  type CardExportReport, type CardExportRequest, type CardExportScope,
} from "@/lib/card-export";

function exportWarnings(report: CardExportReport) {
  const dropped = report.newCardsWithDroppedDueDates;
  return [
    report.missingMedia > 0 && `${report.missingMedia.toLocaleString()} missing or unsupported attachments.`,
    report.simplifiedCards > 0 && "List steps and card types without a direct match were saved as basic cards.",
    report.mergedTags > 0 && "Sibling cards share their note’s tags in Anki.",
    report.changedTags > 0 && "Anki tags use underscores in place of spaces.",
    report.changedIdentities > 0 && "Some cards shared an original Anki identity and received new IDs.",
    dropped > 0 && (dropped === 1
      ? "Anki keeps 1 card new and omits its manually set due date."
      : `Anki keeps ${dropped.toLocaleString()} cards new and omits their manually set due dates.`),
    report.changedNoteTypes > 0 && "Anki may report conflicts when updating notes with a different original note type.",
  ].filter(Boolean).join(" ");
}

function CardExportDialog({ request, onClose }: { request: CardExportRequest; onClose: () => void }) {
  const { data: modules } = useModules();
  const [scope, setScope] = useState<CardExportScope["type"]>(request.selected?.length ? "selection" : request.moduleId ? "module" : "all");
  const [format, setFormat] = useState<CardExportOptions["format"]>("anki");
  const [scheduling, setScheduling] = useState(true);
  const [progress, setProgress] = useState<CardExportProgress>();
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const job = useRef<AbortController | null>(null);
  const options = [
    ...(request.selected?.length ? [{ type: "selection" as const, label: `${request.selected.length.toLocaleString()} selected ${request.selected.length === 1 ? "card" : "cards"}` }] : []),
    ...(request.moduleId ? [{ type: "module" as const, label: modules?.find(module => module.id === request.moduleId)?.name || "Current module" }] : []),
    { type: "all" as const, label: "All modules" },
  ];
  const busy = !!progress;
  const label = options.find(option => option.type === scope)?.label;
  const isAnki = format === "anki";

  async function save() {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setError("");
    setProgress({ phase: "cards", written: 0, total: 0 });
    const selectedScope: CardExportScope = scope === "selection" && request.selected ? { type: scope, ids: request.selected }
      : scope === "module" && request.moduleId ? { type: scope, id: request.moduleId } : { type: "all" };
    try {
      const report = await saveCardExport({ scope: selectedScope, format, includeScheduling: isAnki && scheduling }, controller.signal, setProgress);
      if (report) {
        const warnings = exportWarnings(report);
        if (warnings) toast.warning("Export details", { description: warnings, duration: 8000 });
        else toast(`Exported ${report.cards.toLocaleString()} ${report.cards === 1 ? "card" : "cards"}`);
        onClose();
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    } finally {
      job.current = null;
      setProgress(undefined);
      setCancelling(false);
    }
  }

  function cancel() {
    if (job.current) {
      setCancelling(true);
      job.current.abort();
    } else {
      onClose();
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !job.current) onClose(); }}>
    <DialogContent showCloseButton={false} className="max-w-sm">
      <DialogHeader><DialogTitle>Export cards</DialogTitle>
        <DialogDescription className="sr-only">Choose which cards to export and their file format.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="flex items-center justify-between gap-3">
          <span id="card-export-scope" className="text-sm">Scope</span>
          {options.length === 1 ? <span className="text-sm">{label}</span> : <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="secondary" disabled={busy}
              aria-labelledby="card-export-scope card-export-scope-value" className="min-w-0 max-w-56 justify-between" />}>
              <span id="card-export-scope-value" className="truncate">{label}</span><ChevronDown />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {options.map(option => <DropdownMenuItem key={option.type} onClick={() => setScope(option.type)}>
                <span className="max-w-64 truncate">{option.label}</span>
              </DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
        <div className="flex items-center justify-between gap-3">
          <span id="card-export-format" className="text-sm">Format</span>
          <div className="flex gap-1" role="group" aria-labelledby="card-export-format">
            <Button size="sm" variant={isAnki ? "pressed" : "ghost"} aria-pressed={isAnki} disabled={busy}
              onClick={() => setFormat("anki")}>Anki package</Button>
            <Button size="sm" variant={!isAnki ? "pressed" : "ghost"} aria-pressed={!isAnki} disabled={busy}
              onClick={() => setFormat("csv")}>CSV</Button>
          </div>
        </div>
        <div className="grid gap-2">
          {isAnki && <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
            Include scheduling and history
            <Switch checked={scheduling} onCheckedChange={setScheduling} disabled={busy} />
          </label>}
          <p className="text-xs leading-relaxed text-muted-foreground">
            {isAnki ? "List answers reveal together. Editable image masks require Anki 23.10 or later."
              + (scheduling ? " Review due times are saved as dates." : "")
              : "CSV keeps plain text, with labels for images and audio."}
          </p>
        </div>
        {progress && <div className="grid gap-2 text-xs text-muted-foreground" role="status">
          {cancelling ? "Cancelling…" : !progress.total ? "Preparing export…" :
            `${progress.phase === "media" ? "Packing attachments" : "Writing cards"} ${progress.written.toLocaleString()} / ${progress.total.toLocaleString()}`}
          <progress aria-label="Export progress" className="h-1 w-full accent-primary"
            value={progress.total ? progress.written : undefined} max={progress.total || 1} />
        </div>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={cancel} disabled={cancelling}>Cancel</Button>
        <Button onClick={() => void save()} disabled={busy}>Export</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function ExportCards() {
  const [request, setRequest] = useState<CardExportRequest>();
  useEffect(() => onCardExportRequest(next => setRequest(current => current ?? next)), []);
  return request && <CardExportDialog request={request} onClose={() => {
    setRequest(undefined);
    request.onClose?.();
  }} />;
}
