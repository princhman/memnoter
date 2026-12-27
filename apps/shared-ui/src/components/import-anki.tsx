import { MiddleTruncate } from "./middle-truncate";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, FileSpreadsheet, Layers, ListTree } from "lucide-react";
import { Switch } from "./ui/switch";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { openDroppedAnki } from "@/lib/anki-media";
import { parseCardTable, planCardTable, planRemNote, type CardTable, type ColumnRole, type PreviewCard } from "@/lib/card-import-text";
import { cn } from "@/lib/utils";
import { IMPORT_ANKI_EVENT } from "@/lib/app-events";
import { call } from "@/lib/backend";
import { ANKI_CARDS_PER_MODULE, ankiSourceKey, ankiSourceKeys, deckTree, defaultSelection, prepareAnkiImport, type AnkiImportPlan, type AnkiSelection, type DeckNode, type DeckRole } from "@/lib/anki-import";
import { ANKI_SOURCES_CHANGED, importAnki, importedAnkiSources, sampleImportedCards, type AnkiSession, type CardImportResult } from "@/lib/import-anki";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { importCheckboxClass } from "./import-note-list";
import { modulesCache } from "@/lib/modules";
import { queryClient } from "@/lib/query-client";

// "a", "a and b", "a, b and c".
const listLabel = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
const countLabel = (count: number, noun: string) => `${count.toLocaleString()} ${count === 1 ? noun : noun.endsWith("entry") ? noun.slice(0, -1) + "ies" : noun + "s"}`;

type Source = "choose" | "anki" | "table" | "remnote";
type TextDraft = { source: "table" | "remnote"; text: string; fileName: string; runId: string };
const columnRoles: Record<ColumnRole, string> = { question: "Question", answer: "Answer", tags: "Tags", ignore: "Ignore" };
const ankiFile = /\.(apkg|colpkg)$/i;

function CardPreview({ cards }: { cards: PreviewCard[] }) {
  return <dl aria-label="Card preview" className="space-y-3">
    {cards.map(({ question, answer, tags }, index) => <div key={index} className="grid gap-0.5">
      <dt className="line-clamp-2 whitespace-pre-line font-medium">{question}</dt>
      <dd className="line-clamp-2 whitespace-pre-line text-muted-foreground">{answer}</dd>
      {!!tags?.length && <dd className="truncate text-xs text-muted-foreground">{tags.join(", ")}</dd>}
    </div>)}
  </dl>;
}

function ImportSummary({ result, plan, settings }: { result: CardImportResult; plan: AnkiImportPlan; settings: boolean }) {
  const preserved = [
    [result.suspended, "suspended card"], [result.tagged, "tagged card"], [result.flagged, "flagged card"],
    [result.scheduled, "schedule"], [result.reviews, "review"], [result.attachments, "attachment"],
  ] as const;
  const skipped = [
    ...(plan.duplicateCards ? [`${countLabel(plan.duplicateCards, "card")} already imported`] : []),
    ...(plan.skippedCards ? [countLabel(plan.skippedCards, "other card")] : []),
    ...(plan.unusedMedia ? [countLabel(plan.unusedMedia, "unused media file")] : []),
    ...(plan.omittedReviews ? [`${countLabel(plan.omittedReviews, "review log entry")} without an importable rating`] : []),
  ];
  return <>
    <p>Imported {countLabel(result.modules.length, "module")} and {countLabel(result.cards, "card")}.</p>
    {preserved.some(([count]) => count > 0) && <p className="text-muted-foreground">Kept {listLabel(preserved.filter(([count]) => count).map(([count, noun]) => countLabel(count, noun)))}.</p>}
    {settings && <p className="text-muted-foreground">Applied Anki study settings{result.settingsModules > 0 ? ` with deck options for ${countLabel(result.settingsModules, "module")}` : ""}.</p>}
    {!!plan.adapted?.length && <ul className="space-y-1 text-muted-foreground">{plan.adapted.map(message => <li key={message}>{message}</li>)}</ul>}
    {!!skipped.length && <p className="text-muted-foreground">Left out {listLabel(skipped)}.</p>}
    {(result.warnings.length > 0 || result.scheduled > 0) && <details>
      <summary className="cursor-pointer font-medium">Import details</summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {result.scheduled > 0 && <li>Memnoter estimated FSRS memory from the imported reviews or schedule.</li>}
        {result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
      </ul>
    </details>}
  </>;
}

export function ImportAnkiDialog({ onImported }: { onImported: (result: CardImportResult) => void }) {
  const [source, setSource] = useState<Source | null>(null);
  const [session, setSession] = useState<AnkiSession>();
  const active = useRef<AnkiSession | undefined>(undefined);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  const [selection, setSelection] = useState<AnkiSelection>({ roles: {} });
  const [splitLargeDecks, setSplitLargeDecks] = useState(true);
  const [namesByKey, setNames] = useState(new Map<string, string>());
  const [foldersByKey, setFolders] = useState(new Map<string, string>());
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [skipExisting, setSkipExisting] = useState(true);
  const [studyDefaults, setStudyDefaults] = useState(false);
  const [summary, setSummary] = useState<{ result: CardImportResult; plan: AnkiImportPlan; settings: boolean }>();
  const [draft, setDraft] = useState<TextDraft>();
  const [table, setTable] = useState<CardTable>();
  const [mapping, setMapping] = useState<ColumnRole[]>([]);
  const [header, setHeader] = useState(false);
  const [completedRows, setCompletedRows] = useState<string[]>([]);
  const textFile = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [prepared, setPrepared] = useState<{ session: AnkiSession; options: AnkiSelection; result: { plan: AnkiImportPlan } | { error: string } }>();

  // The dialog keeps its contents while it animates away.
  const [closing, setClosing] = useState(false);
  const close = () => setClosing(true);
  const reset = (next: Source | null) => {
    setClosing(false);
    setSource(next); setSession(undefined); setPrepared(undefined); setSummary(undefined); setDraft(undefined);
    setTable(undefined); setKnown([]); setCompletedRows([]); setStep(0); setError(""); setProgress("");
  };
  const pickAnki = async (file?: File) => {
    if (busyRef.current || active.current) return;
    busyRef.current = true;
    if (file) reset("choose");
    setBusy(true); setError(""); setProgress("Opening Anki package…");
    let selected: AnkiSession | null = null;
    try {
      selected = file ? await openDroppedAnki(file) : await call<AnkiSession | null>("pick_anki_package");
      if (!selected) return;
      const keys = ankiSourceKeys(selected.package);
      const [existing, hasReviewed] = await Promise.all([
        importedAnkiSources(keys, setProgress), call<boolean>("has_reviewed_cards"),
      ]);
      if (!mounted.current) return;
      active.current = selected;
      setKnown(existing); setSkipExisting(true); setStudyDefaults(!hasReviewed);
      setSelection(defaultSelection(selected.package.decks));
      setSplitLargeDecks(true); setNames(new Map()); setFolders(new Map()); setCollapsed(new Set());
      setPrepared(undefined); setStep(0); setSession(selected); setSource("anki");
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (selected && active.current !== selected) void call("close_anki_package", { sourceId: selected.sourceId }).catch(console.error);
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    const open = () => { setClosing(false); setSource(previous => previous ?? "choose"); };
    const over = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? []).filter(file => ankiFile.test(file.name));
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (files.length > 1) { open(); setError("Drop one Anki package at a time."); return; }
      void pickAnki(files[0]);
    };
    window.addEventListener(IMPORT_ANKI_EVENT, open);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop, true);
    return () => {
      mounted.current = false;
      window.removeEventListener(IMPORT_ANKI_EVENT, open);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop, true);
    };
  }, []);
  useEffect(() => {
    if (!session) return;
    return () => {
      active.current = undefined;
      void call("close_anki_package", { sourceId: session.sourceId }).catch(e => console.error("Could not release Anki package", e));
    };
  }, [session]);

  const options = useMemo(() => ({ ...selection, splitLargeDecks, skipSourceKeys: skipExisting ? known : undefined }), [selection, splitLargeDecks, known, skipExisting]);
  const large = useMemo(() => (session?.package.decks.reduce((sum, deck) => sum + deck.cardCount, 0) ?? 0) > ANKI_CARDS_PER_MODULE, [session]);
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
  const ankiPlan = localPlan ?? (result && "plan" in result ? result.plan : undefined);
  const preview = useMemo(() => {
    if (!draft || step === 0 || source === "anki") return;
    if (draft.source === "remnote") return planRemNote(draft.text, draft.fileName, draft.runId);
    if (table) return planCardTable(table, mapping, header, draft.fileName, draft.runId, new Set(completedRows));
  }, [draft, step, source, table, mapping, header, completedRows]);
  const plan = ankiPlan ?? preview?.plan;
  const ankiPreview = useMemo(() => source === "anki" && step === 2 && ankiPlan
    ? sampleImportedCards(ankiPlan) : [], [source, step, ankiPlan]);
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
  const startText = (kind: "table" | "remnote") => {
    reset(kind);
    setNames(new Map()); setFolders(new Map());
    setDraft({ source: kind, text: "", fileName: "", runId: crypto.randomUUID() });
  };
  const previewText = (value: TextDraft) => {
    setError("");
    try {
      if (value.source === "table") {
        const parsed = parseCardTable(value.text, value.fileName);
        setTable(parsed); setMapping(parsed.mapping); setHeader(parsed.header);
      }
      setStep(1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const readTextFile = async (file: File) => {
    if (!draft || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const value = { ...draft, text: await file.text(), fileName: file.name, runId: crypto.randomUUID() };
      setDraft(value);
      previewText(value);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const previewAnki = async () => {
    if (!session || busyRef.current) return;
    if (!skipExisting) { setStep(2); return; }
    busyRef.current = true;
    setBusy(true); setError(""); setProgress("Checking for cards already here…");
    try {
      const existing = await importedAnkiSources(ankiSourceKeys(session.package), setProgress);
      const previous = new Set(known);
      const changed = existing.length !== previous.size || existing.some(key => !previous.has(key));
      if (changed) setKnown(existing);
      setStep(changed ? 0 : 2);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false); busyRef.current = false;
    }
  };
  const save = async () => {
    if (!plan || invalid || busyRef.current) return;
    setProgress(""); setBusy(true); busyRef.current = true; setError("");
    const settings = source === "anki" && studyDefaults;
    try {
      const result = await importAnki(session, { ...plan, modules }, setProgress, { useAnkiSettings: settings, skipExisting: source !== "anki" || skipExisting });
      setSummary({ result, plan, settings });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(session && message === ANKI_SOURCES_CHANGED ? "" : message);
      try {
        if (session) {
          setKnown(await importedAnkiSources(ankiSourceKeys(session.package), setProgress));
          setSkipExisting(true);
          setStep(0);
        } else {
          const keys = plan.modules.flatMap(module => module.histories.flatMap(({ anki }) => ankiSourceKey(anki) ?? []));
          setCompletedRows(await call<string[]>("imported_card_sources", { keys }));
          setStep(1);
        }
      } catch (error) { console.error("Could not refresh import receipts", error); }
    } finally {
      void Promise.all([modulesCache.invalidate(), queryClient.invalidateQueries({ queryKey: ["sidebar-items"] })]).catch(console.error);
      setBusy(false); busyRef.current = false;
    }
  };
  const finish = () => {
    const result = summary?.result;
    close();
    if (result?.modules.length) onImported(result);
  };
  const titles = ["Choose decks", "Name modules and folders", "Review import"];
  const title = summary ? "Import complete" : source === "anki" ? titles[step] :
    source === "table" || source === "remnote" ? (step ? "Preview cards" : source === "table" ? "Import cards from text" : "Import RemNote cards") : "Import cards";

  return <Dialog open={source !== null && !closing} onOpenChange={open => { if (!open && !busy) close(); }}
    onOpenChangeComplete={open => { if (!open) reset(null); }}>
    <DialogContent showCloseButton={!busy && !summary} className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-2xl">
      <DialogHeader className="shrink-0"><DialogTitle>{title}</DialogTitle></DialogHeader>
      <div key={`${source}:${step}:${!!summary}`} className="@container/decks min-h-0 space-y-3 overflow-y-auto overscroll-contain text-sm">
        {summary && <ImportSummary {...summary} />}
        {!summary && source === "choose" && <div className="grid gap-1">
          <Button variant="ghost" className="h-auto justify-start gap-3 p-2 text-left" disabled={busy} onClick={() => void pickAnki()}>
            <Layers /><span className="grid gap-0.5"><span>Anki package</span><span className="text-xs font-normal text-muted-foreground">Deck or collection (.apkg, .colpkg)</span></span>
          </Button>
          <Button variant="ghost" className="h-auto justify-start gap-3 p-2 text-left" disabled={busy} onClick={() => startText("table")}>
            <FileSpreadsheet /><span className="grid gap-0.5"><span>Text or spreadsheet</span><span className="text-xs font-normal text-muted-foreground">CSV, TSV, Anki plain text, or Quizlet</span></span>
          </Button>
          <Button variant="ghost" className="h-auto justify-start gap-3 p-2 text-left" disabled={busy} onClick={() => startText("remnote")}>
            <ListTree /><span className="grid gap-0.5"><span>RemNote Markdown</span><span className="text-xs font-normal text-muted-foreground">Outline with flashcards</span></span>
          </Button>
        </div>}
        {!summary && source === "anki" && <>
          {step === 0 && <>
            <p className="font-medium"><MiddleTruncate text={session?.fileName ?? ""} /></p>
            {tree.some(node => node.total) ? <div>{tree.map(node => renderNode(node, false))}</div>
              : <p className="text-muted-foreground">This package contains no cards.</p>}
            {hasLargeDeck && <label className="flex items-start gap-2 leading-5">
              <input type="checkbox" className={importCheckboxClass} checked={splitLargeDecks} onChange={event => setSplitLargeDecks(event.target.checked)} />
              Split large decks into modules of about 2,000 cards
            </label>}
            {!!known.length && <label className="flex items-start gap-2 leading-5">
              <input type="checkbox" className={importCheckboxClass} checked={skipExisting} onChange={event => setSkipExisting(event.target.checked)} />
              <span>Skip cards already here <span className="text-muted-foreground">({known.length.toLocaleString()})</span></span>
            </label>}
            {plan && !modules.length && !!plan.duplicateCards && <p role="status" className="text-muted-foreground">There are no new cards in the selected decks.</p>}
          </>}
          {session && !plan && !prepareError && <p role="status">Preparing decks…</p>}
          {prepareError && <p role="alert" className="text-destructive">{prepareError}</p>}
          {step === 1 && modules.map(module => <section key={module.key} className="grid grid-cols-1 gap-2 p-1 sm:grid-cols-2 sm:gap-x-3">
            <label className="grid gap-2"><span className="font-medium">Module name <span aria-hidden className="ml-1 text-xs font-normal text-muted-foreground">{countLabel(module.cards, "card")}</span></span>
              <Input value={namesByKey.get(module.key) ?? module.name} onChange={event => setNames(new Map(namesByKey).set(module.key, event.target.value))} /></label>
            <label className="grid gap-2"><span className="font-medium">Folder</span>
              <Input value={foldersByKey.get(module.key) ?? module.folder ?? ""} placeholder="No folder" onChange={event => setFolders(new Map(foldersByKey).set(module.key, event.target.value))} /></label>
          </section>)}
          {step === 1 && invalid && <p role="alert" className="text-destructive">Give each module a unique, non-empty name.</p>}
          {step === 2 && plan && <>
            <p className="text-muted-foreground">{countLabel(modules.length, "module")}, {countLabel(plan.cards, "card")} and {countLabel(plan.images.length, "attachment")}</p>
            <ul className="max-h-44 overflow-y-auto">{modules.map(m => <li key={m.key} className="flex items-baseline justify-between gap-3 py-1">
              <span className="min-w-0">{m.name}{m.folder && <span className="text-muted-foreground"> in {m.folder}</span>}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{countLabel(m.cards, "card")}</span>
            </li>)}</ul>
            {ankiPreview.length > 0 && <details>
              <summary className="cursor-pointer font-medium">Preview cards</summary>
              <div className="mt-2"><CardPreview cards={ankiPreview} /></div>
            </details>}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-4">
                <label htmlFor="anki-study-defaults" className="font-medium">Use Anki study settings</label>
                <Switch id="anki-study-defaults" checked={studyDefaults} onCheckedChange={setStudyDefaults} disabled={busy} aria-describedby="anki-study-description" />
              </div>
              <p id="anki-study-description" className="text-xs leading-relaxed text-muted-foreground">20 new cards and 200 reviews a day, a 4 AM start, all of today’s reviews at once, and related cards kept apart until tomorrow.</p>
              {modules.some(module => module.studyOptions) && <p className="text-xs text-muted-foreground">Saved deck limits and retention apply to their modules.</p>}
            </div>
          </>}
        </>}
        {!summary && draft && step === 0 && <>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="card-import-text" className="font-medium">Paste {draft.source === "remnote" ? "Markdown" : "cards"}</label>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => textFile.current?.click()}>Choose file…</Button>
          </div>
          <input ref={textFile} type="file" hidden accept={draft.source === "remnote" ? ".md,.markdown,.txt" : ".csv,.tsv,.txt,text/plain"} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void readTextFile(file);
          }} />
          <textarea id="card-import-text" className={cn("w-full resize-y rounded-lg bg-muted p-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring", draft.source === "remnote" ? "min-h-48" : "min-h-36")}
            value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })} disabled={busy} />
        </>}
        {!summary && draft && step === 1 && preview && <>
          {table && draft.source === "table" && <>
            <label className="flex items-center gap-2">
              <input type="checkbox" className={importCheckboxClass} checked={header} onChange={event => setHeader(event.target.checked)} />
              First row contains column names
            </label>
            <div className="grid gap-1">
              {mapping.map((role, index) => <div key={index} className="flex min-w-0 items-center justify-between gap-3">
                <span className="truncate">{table.labels[index] || (header ? table.rows[0]?.[index] : undefined) || `Column ${index + 1}`}</span>
                {table.metadataColumns.includes(index) ? <span className="pr-2 text-muted-foreground">{table.deck === index ? "Deck" : "Skip metadata"}</span> :
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={`Column ${index + 1}: ${columnRoles[role]}`} />} >
                      {columnRoles[role]} <ChevronDown />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuRadioGroup value={role} onValueChange={value => setMapping(mapping.map((previous, i) =>
                        i === index ? value as ColumnRole : (value === "question" || value === "answer") && value === previous ? "ignore" : previous))}>
                        {Object.entries(columnRoles).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>}
              </div>)}
            </div>
          </>}
          {modules.length === 1 && <label className="grid gap-2"><span className="font-medium">Module name</span>
            <Input value={namesByKey.get(modules[0].key) ?? modules[0].name} onChange={event => setNames(new Map(namesByKey).set(modules[0].key, event.target.value))} /></label>}
          {preview.cards.length > 0 ? <CardPreview cards={preview.cards} /> :
            <p role="status" className="text-muted-foreground">{draft.source === "table" ? "Map a question and an answer column with text in both." : "This outline contains no supported cards. You can import it as notes."}</p>}
        </>}
        {!summary && !!plan?.warnings.length && (step > 0 || source === "anki") && <details><summary className="cursor-pointer font-medium">Import details</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{plan.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </details>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </div>
      {(source !== "choose" || busy || summary) && <DialogFooter className="shrink-0 sm:items-center">
        {busy && <p role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">{progress || "Importing…"}</p>}
        {summary ? <Button autoFocus onClick={finish}>{summary.result.cards ? "Open imported cards" :
          summary.result.modules.length ? "Open imported notes" : "Done"}</Button> : <>
          {source !== "choose" && <Button variant="outline" disabled={busy} onClick={() => {
            setError("");
            if (step > 0) setStep(step - 1); else reset("choose");
          }}>Back</Button>}
          {source === "anki" && step < 2 && <Button disabled={busy || invalid} onClick={() => step === 0 ? setStep(1) : void previewAnki()}>Next</Button>}
          {draft && step === 0 && <Button disabled={busy || !draft.text.trim()} onClick={() => previewText(draft)}>Preview cards</Button>}
          {(source === "anki" && step === 2 || draft && step === 1) && <Button disabled={busy || invalid} onClick={() => void save()}>
            {busy ? "Importing…" : plan?.cards ? `Import ${countLabel(plan.cards, "card")}` : "Import notes"}
          </Button>}
        </>}
      </DialogFooter>}
    </DialogContent>
  </Dialog>;
}
