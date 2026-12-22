import { MiddleTruncate } from "./middle-truncate";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { IMPORT_ANKI_EVENT } from "@/lib/app-events";
import { call } from "@/lib/backend";
import { ANKI_CARDS_PER_MODULE, deckTree, defaultSelection, prepareAnkiImport, type AnkiImportPlan, type AnkiSelection, type DeckNode, type DeckRole } from "@/lib/anki-import";
import { importAnki, type AnkiSession } from "@/lib/import-anki";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { importCheckboxClass } from "./import-note-list";
import { importToast } from "@/lib/import-toast";
import { modulesCache } from "@/lib/modules";
import { queryClient } from "@/lib/query-client";

const countLabel = (count: number, noun: string) => `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;

export function ImportAnkiDialog({ onImported }: { onImported: (id: string) => Promise<void> }) {
  const [session, setSession] = useState<AnkiSession>();
  // The decks stay on screen until the closing dialog is gone.
  const [open, setOpen] = useState(false);
  const active = useRef<AnkiSession | undefined>(undefined);
  const busyRef = useRef(false);
  const [selection, setSelection] = useState<AnkiSelection>({ roles: {} });
  const [splitLargeDecks, setSplitLargeDecks] = useState(true);
  const [namesByKey, setNames] = useState(new Map<string, string>());
  const [foldersByKey, setFolders] = useState(new Map<string, string>());
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const close = () => setOpen(false);
  useEffect(() => {
    let picking = false;
    let mounted = true;
    const pick = async () => {
      if (picking || active.current || busyRef.current) return;
      picking = true;
      try {
        const selected = await call<AnkiSession | null>("pick_anki_package");
        if (!selected) return;
        if (!mounted) { await call("close_anki_package", { sourceId: selected.sourceId }); return; }
        active.current = selected;
        setSelection(defaultSelection(selected.package.decks));
        setSplitLargeDecks(true); setNames(new Map()); setFolders(new Map());
        setStep(0); setError(""); setAttempted(false); setSession(selected); setOpen(true);
      } catch (e) { if (mounted) importToast("error", "Could not open Anki package", [String(e)], "error details"); }
      finally { picking = false; }
    };
    window.addEventListener(IMPORT_ANKI_EVENT, pick);
    return () => { mounted = false; window.removeEventListener(IMPORT_ANKI_EVENT, pick); };
  }, []);
  useEffect(() => {
    if (!session) return;
    return () => {
      active.current = undefined;
      void call("close_anki_package", { sourceId: session.sourceId }).catch(e => console.error("Could not release Anki package", e));
    };
  }, [session]);
  const options = useMemo(() => ({ ...selection, splitLargeDecks }), [selection, splitLargeDecks]);
  const large = useMemo(() => (session?.package.decks.reduce((sum, deck) => sum + deck.cardCount, 0) ?? 0) > ANKI_CARDS_PER_MODULE, [session]);
  const [prepared, setPrepared] = useState<{ session: AnkiSession; options: AnkiSelection; result: { plan: AnkiImportPlan } | { error: string } }>();
  useEffect(() => {
    if (!session || !large) return;
    const worker = new Worker(new URL("../lib/anki-import.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<{ plan: AnkiImportPlan } | { error: string }>) => {
      setPrepared({ session, options, result: data });
      worker.terminate();
    };
    worker.onmessageerror = () => {
      setPrepared({ session, options, result: { error: "Could not read the prepared Anki import." } });
      worker.terminate();
    };
    worker.onerror = event => {
      setPrepared({ session, options, result: { error: event.message || "Could not prepare Anki import." } });
      worker.terminate();
    };
    try {
      worker.postMessage({ package: session.package, selection: options });
    } catch (error) {
      setPrepared({ session, options, result: { error: String(error) } });
      worker.terminate();
    }
    return () => worker.terminate();
  }, [session, options, large]);
  const localPlan = useMemo(() => session && !large ? prepareAnkiImport(session.package, options) : undefined, [session, options, large]);
  const result = prepared?.session === session && prepared?.options === options ? prepared.result : undefined;
  const plan = localPlan ?? (result && "plan" in result ? result.plan : undefined);
  // Splitting changes the chunks, but the card count for the same deck roles stays the same.
  const previousPlan = prepared && prepared.session === session && prepared.options.roles === options.roles && "plan" in prepared.result
    ? prepared.result.plan : undefined;
  const hasLargeDeck = (plan ?? previousPlan)?.hasLargeDeck;
  const prepareError = result && "error" in result ? result.error : undefined;
  const tree = useMemo(() => deckTree(session?.package.decks ?? []), [session]);
  const modules = plan?.modules.map(module => ({
    ...module,
    name: (namesByKey.get(module.key) ?? module.name).trim(),
    folder: (foldersByKey.get(module.key) ?? module.folder)?.trim() || null,
  })) ?? [];
  const invalid = !modules.length || modules.some(module => !module.name) || new Set(modules.map(module => module.name)).size !== modules.length;
  const changeRole = (node: DeckNode, role: DeckRole) => {
    const roles = { ...selection.roles, [node.key]: role };
    const children = (parent: DeckNode) => parent.children.forEach(child => {
      if (role === "module") roles[child.key] = "heading";
      else if (role === "skip") roles[child.key] = "skip";
      else if (roles[child.key] === "module") return;
      children(child);
    });
    children(node);
    setSelection({ ...selection, roles });
  };
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setCollapsed(previous => { const next = new Set(previous); if (!next.delete(key)) next.add(key); return next; });
  // One row per deck: disclosure, name with its card count, and its role.
  const renderNode = (node: DeckNode, ancestor: boolean, depth = 0): ReactNode => {
    if (!node.total) return null;
    const role = selection.roles[node.key] ?? "skip";
    const nested = node.children.filter(child => child.total);
    const open = !collapsed.has(node.key);
    return <div key={node.key}>
      <div className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 py-1 @min-[24rem]/decks:grid-cols-[1.25rem_minmax(0,1fr)_11rem]" style={{ paddingInlineStart: `min(${depth}rem, 20%)` }}>
        {nested.length
          ? <button type="button" aria-label={`${open ? "Collapse" : "Expand"} ${node.name}`} aria-expanded={open} onClick={() => toggle(node.key)} className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted">
              <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
            </button>
          : <span className="size-5 shrink-0" aria-hidden />}
        <span className="flex min-w-0 items-baseline gap-2">
          <MiddleTruncate text={node.name} title={node.key} />
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{countLabel(node.total, "card")}</span>
        </span>
        <select aria-label={`Role for ${node.key}`} value={role} disabled={busy} onChange={e => changeRole(node, e.target.value as DeckRole)} className="form-menu-select col-start-2 h-8 w-full min-w-0 rounded-md bg-muted px-2 text-foreground @min-[24rem]/decks:col-start-3">
          <option value="module">Module</option>
          {ancestor && <><option value="heading">Heading</option><option value="merge">Merge into parent</option></>}
          <option value="skip">Skip</option>
        </select>
      </div>
      {open && nested.map(child => renderNode(child, role === "module" || (ancestor && role !== "skip"), depth + 1))}
    </div>;
  };
  const save = async () => {
    if (!session || !plan || invalid || attempted) return;
    setProgress(""); setBusy(true); busyRef.current = true; setError(""); setAttempted(true);
    // Saved modules may already sit in folders; the sidebar must see them before anything can reorder it.
    const refresh = () => Promise.all([modulesCache.invalidate(), queryClient.invalidateQueries({ queryKey: ["sidebar-items"] })]);
    try {
      const result = await importAnki(session, { ...plan, modules }, setProgress);
      await refresh();
      close();
      importToast("success", `Imported ${countLabel(result.modules.length, "module")} and ${countLabel(result.cards, "card")}.`, result.warnings, result.warnings.length === 1 ? "warning" : "warnings");
      if (result.modules[0]) await onImported(result.modules[0].id);
    } catch (e) { setError(String(e)); void refresh(); }
    finally { setBusy(false); busyRef.current = false; }
  };
  return <>
    <Dialog open={open} onOpenChange={next => { if (!next && !busy) close(); }}
      onOpenChangeComplete={next => { if (!next) { setSession(undefined); setPrepared(undefined); } }}>
      <DialogContent showCloseButton={!busy} className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>Import Anki deck</DialogTitle>
          <p className="text-muted-foreground">Step {step + 1} of 3, {["Choose decks", "Name modules and folders", "Review"][step]}</p>
        </DialogHeader>
        <div key={step} className="@container/decks min-h-0 space-y-3 overflow-y-auto overscroll-contain text-sm">
          {step === 0 && <>
            <p className="font-medium"><MiddleTruncate text={session?.fileName ?? ""} /></p>
            {tree.some(node => node.total) ? <div>{tree.map(node => renderNode(node, false))}</div>
              : <p className="text-muted-foreground">This package contains no cards.</p>}
          </>}
          {step === 0 && hasLargeDeck && <label className="flex items-start gap-2 leading-5">
            <input type="checkbox" className={importCheckboxClass} checked={splitLargeDecks} onChange={event => setSplitLargeDecks(event.target.checked)} />
            Split large decks into modules of about 2,000 cards
          </label>}
          {session && !plan && !prepareError && <p role="status">Preparing decks…</p>}
          {prepareError && <p role="alert" className="text-destructive">{prepareError}</p>}
          {step === 1 && modules.map(module => <section key={module.key} className="grid grid-cols-1 gap-2 p-1 sm:grid-cols-2 sm:gap-x-3">
            <label className="grid gap-2"><span className="font-medium">Module name <span aria-hidden className="ml-1 text-xs font-normal text-muted-foreground">{countLabel(module.cards, "card")}</span></span>
              <Input value={namesByKey.get(module.key) ?? module.name} onChange={e => setNames(new Map(namesByKey).set(module.key, e.target.value))} /></label>
            <label className="grid gap-2"><span className="font-medium">Folder</span>
              <Input value={foldersByKey.get(module.key) ?? module.folder ?? ""} placeholder="No folder" onChange={e => setFolders(new Map(foldersByKey).set(module.key, e.target.value))} /></label>
          </section>)}
          {step === 2 && plan && <>
            <p className="text-muted-foreground">{countLabel(modules.length, "module")}, {countLabel(plan.cards, "card")} and {countLabel(plan.images.length, "image")}</p>
            <ul>{modules.map(m => <li key={m.key} className="flex items-baseline justify-between gap-3 py-1">
              <span className="min-w-0">{m.name}{m.folder && <span className="text-muted-foreground"> in {m.folder}</span>}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{countLabel(m.cards, "card")}</span>
            </li>)}</ul>
          </>}
          {!!plan?.warnings.length && <details><summary className="cursor-pointer font-medium">{countLabel(plan.warnings.length, "warning")}</summary><ul className="mt-2 list-disc space-y-1 pl-5">{plan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
          {plan && invalid && step === 1 && <p role="alert" className="text-destructive">Choose at least one module and give each module a unique, non-empty name.</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        <DialogFooter className="shrink-0 sm:items-center">
          {busy && <p role="status" className="min-w-0 flex-1 truncate text-sm text-muted-foreground" title={progress}>{progress || "Importing…"}</p>}
          <Button variant="outline" disabled={busy} onClick={step > 0 && !attempted ? () => setStep(step - 1) : close}>{step > 0 && !attempted ? "Back" : "Cancel"}</Button>
          {step < 2 ? <Button disabled={step === 0 ? !plan?.modules.length : invalid} onClick={() => setStep(step + 1)}>Next</Button> : <Button disabled={busy || invalid || attempted} onClick={() => void save()}>Import</Button>}</DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
