import { documentName } from "@/lib/pdf-state";
import { documentKinds, DocumentIcon } from "@/lib/document-kinds";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { Popover } from "@base-ui/react/popover";
import { FileText, ArrowUpRight } from "lucide-react";
import { createContext, useContext, useCallback, useEffect, useMemo, useState, useRef, forwardRef, useImperativeHandle, type ReactNode } from "react";
import { NodeViewWrapper, ReactNodeViewRenderer, ReactRenderer, type NodeViewProps } from "@tiptap/react";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import { shift, size } from "@floating-ui/dom";
import Suggestion, { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { useNavigate } from "@tanstack/react-router";
import { useSelector } from "@tanstack/react-store";
import { createStore } from "@tanstack/react-store";
import { getFoldedRanges, getFoldedIds } from "@/lib/heading-fold";
import { stopScrollRestore } from "@/lib/view-persistence";
import { Mention, mentionPage, mentionPageRange, mentionTarget, type MentionTarget } from "@/lib/mention";
import { useMentionNotes } from "@/lib/use-mentions";
import { useDocuments } from "@/lib/use-documents";
import { backlinks, mentionLabel, type MentionBankItem } from "@/lib/mention-index";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { bankIndexQuery, questionLabel, useBankGate, type BankIndex } from "@/lib/question-bank";
import { setModulePage } from "@/lib/store";
import type { DocumentRecord } from "@/lib/documents";
import { IS_MAC } from "@/lib/platform";
import { openPdfPane, requestPdfPage } from "@/lib/pdf-pane";
import { openPdfDestination, type PdfDestination } from "@/lib/pdf-destinations";
import { toast } from "sonner";
import { NoteMentionPreview, PdfMentionPreview, usePdfMentionDocument } from "./mention-preview";
import { InsertMenu, type InsertMenuHandle, type InsertItem } from "./insert-menu";

type Target = NonNullable<ReturnType<typeof mentionTarget>>;
const EMPTY_FILES: DocumentRecord[] = [];
const MAX_MENTION_RESULTS = 100;
const mentionSuggestKey = new PluginKey("mention-suggest");
function previewFileId(item: InsertItem | undefined, target: MentionTarget | undefined) {
  if (target?.kind === "file") return target.id;
  if (item?.id?.startsWith("pdf:")) return item.id.slice(4);
}
const Context = createContext<Omit<ReturnType<typeof useMentionNotes>, "modules"> & { files: DocumentRecord[]; bankItems: MentionBankItem[] } | null>(null);
export function MentionProvider({ children }: { children: ReactNode }) {
  const { modules, ...notes } = useMentionNotes();
  const { data: files = EMPTY_FILES } = useDocuments();
  const bankEnabled = useBankGate();
  const queries = useMemo(() => modules.map(module => bankIndexQuery(module.id, bankEnabled)), [modules, bankEnabled]);
  const combine = useCallback((results: UseQueryResult<BankIndex | null>[]) => ({
    items: results.flatMap(({ data: bank }, index): MentionBankItem[] => {
      const moduleId = modules[index].id;
      const questions = [...(bank?.questions ?? [])].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      return [
        ...questions.map(({ id, title, sourcePdfFileId }, number) => ({ kind: "question" as const, moduleId, id, title: questionLabel(title, number + 1), sourcePdfFileId })),
        ...(bank?.worksheets ?? []).map(({ id, title }) => ({ kind: "worksheet" as const, moduleId, id, title: title || "Worksheet" })),
      ];
    }),
    loading: bankEnabled && results.some(result => result.isPending),
  }), [modules, bankEnabled]);
  const banks = useQueries({ queries, combine });
  return <Context.Provider value={{ ...notes, files, bankItems: banks.items, loading: notes.loading || banks.loading }}>{children}</Context.Provider>;
}
function useCatalog() {
  const value = useContext(Context);
  if (!value) throw new Error("MentionProvider missing");
  return value;
}
// The module open in the editor, so @ lists it first.
let editingModule = "";
const jump = createStore<{ moduleId: string; kind: "heading" | "image" | "mention"; id: string } | null>(null);
function useOpenReference() {
  const navigate = useNavigate();
  return (target: Target, besideModule?: string) => {
    if (target.kind === "file" || target.kind === "pdf-page") {
      const page = target.kind === "pdf-page" ? mentionPage(target.locator) : mentionPageRange(target.locator)?.start;
      if (besideModule) {
        if (page) requestPdfPage(target.id, page, besideModule);
        openPdfPane(besideModule, target.id);
        return;
      }
      void navigate({ to: "/files/$documentId", params: { documentId: target.id }, search: page ? { page } : {} });
      return;
    }
    if (target.kind === "question" || target.kind === "worksheet") {
      if (target.nodeId) void navigate({ to: "/questions", search: { module: target.id, [target.kind]: target.nodeId } });
      return;
    }
    if (target.kind !== "module" && target.kind !== "heading" && target.kind !== "image") return;
    const kind = target.kind === "image" ? "image" : "heading";
    if (kind === "image") setModulePage(target.id, "notes");
    jump.setState(() => target.nodeId ? { moduleId: target.id, kind, id: target.nodeId } : null);
    void navigate({ to: "/$moduleId", params: { moduleId: target.id } });
  };
}
export function MentionNavigation({ editor, moduleId, ready }: { editor: Editor | null; moduleId: string; ready: boolean }) {
  const request = useSelector(jump, state => state);
  useEffect(() => { editingModule = moduleId; }, [moduleId]);
  useEffect(() => {
    if (!editor || !ready || request?.moduleId !== moduleId) return;
    let position: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      const id = request.kind === "heading" && node.type.name === "heading" ? node.attrs["data-toc-id"]
        : request.kind === "image" && (node.type.name === "image" || node.type.name === "inlineImage") ? node.attrs.imageId
        : request.kind === "mention" && node.type.name === "mention" ? node.attrs.mentionId : null;
      if (id === request.id) position = pos;
    });
    if (position !== null) {
      // A pending restore of this note's saved scroll would pull the view
      // back off the reference destination once layout settles.
      stopScrollRestore();
      editor.commands.showDocument();
      const destination = position;
      const hiddenBy = new Set(getFoldedRanges(editor.state).filter(range => destination >= range.from && destination < range.to).map(range => range.id));
      if (hiddenBy.size) editor.commands.setFolds(getFoldedIds(editor.state).filter(id => !hiddenBy.has(id)));
      if (request.kind === "image") {
        const { state, view } = editor;
        view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, destination)));
        view.dom.focus({ preventScroll: true });
        const image = view.nodeDOM(destination);
        if (image instanceof HTMLElement) image.scrollIntoView({ block: "center", inline: "nearest" });
      } else {
        editor.commands.setTextSelection(position + (request.kind === "heading" ? 1 : 0));
        editor.commands.focus();
        editor.commands.scrollIntoView();
      }
    }
    jump.setState(() => null);
  }, [editor, ready, moduleId, request]);
  return null;
}
function MentionChip({ node }: NodeViewProps) {
  const catalog = useCatalog();
  const open = useOpenReference();
  const target = mentionTarget(node.attrs.target);
  const label = target ? mentionLabel(catalog.notes, catalog.files, target, catalog.bankItems) : undefined;
  return <NodeViewWrapper as="span" className="mention-chip" contentEditable={false}><button type="button" onMouseDown={event => event.preventDefault()} onClick={event => {
    if (!target || !label) return;
    const fullScreen = IS_MAC ? event.metaKey : event.ctrlKey;
    const moduleId = event.currentTarget.closest<HTMLElement>("[data-pdf-note]")?.dataset.pdfNote;
    const assigned = catalog.files.some(file => file.id === target.id && file.moduleId !== null);
    open(target, fullScreen || !assigned ? undefined : moduleId);
  }} title={label ?? "Reference unavailable"}>@{label ?? (catalog.loading ? "Loading…" : "Reference unavailable")}</button></NodeViewWrapper>;
}
export const MentionView = Mention.extend({ addNodeView: () => ReactNodeViewRenderer(MentionChip) });

function insertMention(editor: Editor, range: Range, target: MentionTarget) {
  editor.chain().focus().insertContentAt(range, [
    { type: "mention", attrs: { target, mentionId: crypto.randomUUID() } },
    { type: "text", text: " " },
  ]).run();
}

const MentionMenu = forwardRef<InsertMenuHandle, SuggestionProps<InsertItem, InsertItem>>((props, ref) => {
  const catalog = useCatalog();
  const navigate = useNavigate();
  const menu = useRef<InsertMenuHandle>(null);
  // Where Tab has dug to: a module id, then one section id per level below it.
  const [trail, setTrail] = useState<string[]>([]);
  const [pdfScope, setPdfScope] = useState<{ id: string; query: string; itemId: string } | null>(null);
  const [returnTo, setReturnTo] = useState<{ itemId: string; query: string }>();
  const pdf = catalog.files.find(file => file.id === pdfScope?.id);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [highlightedFileId, setHighlightedFileId] = useState<string>();
  const [warmFileId, setWarmFileId] = useState<string>();
  useEffect(() => {
    if (!highlightedFileId) return;
    // Give a highlight time to settle before starting a PDF worker.
    const timeout = window.setTimeout(() => setWarmFileId(highlightedFileId), 80);
    return () => window.clearTimeout(timeout);
  }, [highlightedFileId]);
  const activeFileId = pdf?.id ?? (warmFileId === highlightedFileId ? highlightedFileId : undefined);
  const activeFile = catalog.files.find(file => file.id === activeFileId);
  const { document: pdfDocument, retry } = usePdfMentionDocument(activeFile?.available ? activeFile.id : undefined);
  const pageCount = pdf ? (pdfDocument?.kind === "ready" ? pdfDocument.pdf.numPages : pdf.pageCount ?? 0) : 0;
  const model = useMemo(() => {
    // The module being edited comes first; the rest keep their order.
    const notes = [...catalog.notes].sort((a, b) => Number(b.id === editingModule) - Number(a.id === editingModule));
    const terms = props.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const query = terms.join(" ");
    const searching = terms.length > 0;
    const matches = (path: string[]) => { const text = path.join(" / ").toLocaleLowerCase(); return terms.every(term => text.includes(term)); };
    const scope = trail[0];
    const parent = trail.length > 1 ? trail[trail.length - 1] : null;
    const enter = new Map<string, string[]>();
    const candidates: (Pick<InsertItem, "title" | "group" | "label" | "detail" | "expandable"> & {
      id: string;
      target?: MentionTarget;
    })[] = [];
    let header = "";
    let initialIndex = 0;
    const maxResults = MAX_MENTION_RESULTS + Number(!!pdf);
    if (pdf && pdfScope) {
      header = documentName(pdf.name);
      const pageQuery = props.query.startsWith(pdfScope.query) ? props.query.slice(pdfScope.query.length) : props.query;
      const prefix = pageQuery.trim().toLocaleLowerCase().replace(/^p(?:age)?[. ]*/, "");
      const wholeDocumentTitle = "Whole document";
      candidates.push({ id: `whole:${pdf.id}`, title: wholeDocumentTitle, group: "",
        label: <span className="flex items-center gap-1.5 font-medium">
          <FileText aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          {wholeDocumentTitle}
        </span>,
        target: { kind: "file", id: pdf.id, nodeId: null, locator: null } });
      for (let page = 1; page <= pageCount && candidates.length < maxResults; page++) {
        const locator = String(page);
        if (locator.startsWith(prefix)) candidates.push({
          id: `page:${locator}`, title: `Page ${locator}`, group: "",
          target: { kind: "pdf-page", id: pdf.id, nodeId: null, locator },
        });
      }
      if (prefix && candidates.length > 1) initialIndex = 1;
    } else for (const note of notes) {
      if (scope && note.id !== scope) continue;
      if (!scope && matches([note.name])) {
        const expandable = note.note.headings.length > 0;
        candidates.push({ id: `module:${note.id}`, title: note.name, group: "", expandable, target: { kind: "module", id: note.id, nodeId: null, locator: null } });
        if (expandable) enter.set(`module:${note.id}`, [note.id]);
      }
      if (!scope && !searching) continue;
      const byId = new Map(note.note.headings.map(heading => [heading.id, heading]));
      const parents = new Set(note.note.headings.map(heading => heading.parentId));
      // Section ids from the module's top down to (and including) a section.
      const chain = (id: string) => { const ids: string[] = []; for (let at = byId.get(id); at && ids.length < 50; at = at.parentId ? byId.get(at.parentId) : undefined) ids.unshift(at.id); return ids; };
      if (scope) header = [note.name, ...trail.slice(1).map(id => byId.get(id)?.title ?? "")].join(" / ");
      for (const heading of note.note.headings) {
        const path = [note.name, ...(heading.path ?? [])];
        if (searching ? !matches([...path, heading.title]) : parent ? heading.parentId !== parent : (heading.path ?? []).length > 0) continue;
        if (searching && parent && !chain(heading.id).slice(0, -1).includes(parent)) continue;
        const id = `heading:${note.id}:${heading.id}`;
        const expandable = parents.has(heading.id);
        candidates.push({ id, title: heading.title, group: "", expandable, ...(searching ? { detail: path.join(" / ") } : {}), target: { kind: "heading", id: note.id, nodeId: heading.id, locator: null } });
        if (expandable) enter.set(id, [note.id, ...chain(heading.id)]);
      }
    }
    if (!scope && !pdfScope) {
      const files = catalog.files.filter(file => matches([file.name]));
      for (const file of files) candidates.push({ id: `file:${file.id}`, title: documentName(file.name), label: <span className="flex items-center gap-2">{documentKinds[file.kind].editable && <DocumentIcon kind={file.kind} className="size-4 shrink-0" />}{documentName(file.name)}</span>, group: "Files", expandable: file.kind === "pdf", target: { kind: "file", id: file.id, nodeId: null, locator: null } });
      for (const note of notes) for (const image of note.note.images) {
        if (matches([note.name, image.title, "image"])) candidates.push({
          id: `image:${note.id}:${image.id}`, title: image.title, detail: note.name, group: "Images",
          target: { kind: "image", id: note.id, nodeId: image.id, locator: null },
        });
      }
      for (const file of catalog.files) if (file.kind === "pdf" && matches([file.name, "pdf pages"])) candidates.push({
        id: `pdf:${file.id}`, title: `${documentName(file.name)} pages`, group: "PDF pages", expandable: true,
      });
      const noteNames = new Map(notes.map(note => [note.id, note.name]));
      const fileNames = new Map(catalog.files.map(file => [file.id, documentName(file.name)]));
      for (const kind of ["question", "worksheet"] as const) for (const item of catalog.bankItems) {
        if (item.kind !== kind) continue;
        const moduleName = noteNames.get(item.moduleId) ?? "";
        const sourceName = item.kind === "question" && item.sourcePdfFileId ? fileNames.get(item.sourcePdfFileId) : undefined;
        const detail = [moduleName, sourceName].filter(Boolean).join(" / ");
        if (matches([moduleName, item.title, kind])) candidates.push({
          id: `${kind}:${item.moduleId}:${item.id}`, title: item.title, detail,
          group: kind === "question" ? "Questions" : "Worksheets",
          target: { kind, id: item.moduleId, nodeId: item.id, locator: null },
        });
      }
    }
    const rank = (title: string) => {
      const text = title.toLocaleLowerCase().trim().replace(/\s+/g, " ");
      return text === query ? 0 : text.startsWith(query) ? 1 : 2;
    };
    const ranked = searching && !pdfScope
      ? candidates.map(candidate => ({ candidate, rank: rank(candidate.title) }))
        .sort((a, b) => a.rank - b.rank).map(({ candidate }) => candidate)
      : candidates;
    const kindOf = (candidate: typeof candidates[number]) => candidate.target?.kind ?? "pdf";
    const counts = new Map<string, number>();
    const kindCount = new Set(ranked.map(kindOf)).size;
    const share = Math.floor(maxResults / Math.max(1, kindCount));
    const selected = new Set(ranked.filter(candidate => {
      const kind = kindOf(candidate);
      const count = counts.get(kind) ?? 0;
      if (count >= share) return false;
      counts.set(kind, count + 1);
      return true;
    }));
    for (const candidate of ranked) {
      if (selected.size >= maxResults) break;
      selected.add(candidate);
    }
    // Keep each group together, ordered by its highest-ranked selected item.
    const groups = new Map<string, typeof candidates>();
    for (const candidate of ranked) if (selected.has(candidate)) {
      const rows = groups.get(candidate.group) ?? [];
      rows.push(candidate);
      groups.set(candidate.group, rows);
    }
    const rows = [...groups.values()].flat();
    const targets = new Map(rows.map(({ id, target }) => [id, target]));
    const items = rows.map(({ target, ...item }): InsertItem => ({
      ...item, expandable: item.expandable || target?.kind === "module", hint: "", keywords: [],
      run: (editor, range) => { if (target) insertMention(editor, range, target); },
    }));
    if (!pdfScope && returnTo?.query === props.query) {
      initialIndex = Math.max(0, items.findIndex(item => item.id === returnTo.itemId));
    }
    return { items, enter, header, targets, initialIndex };
  }, [catalog.notes, catalog.files, catalog.bankItems, pageCount, pdf, pdfScope, props.query, returnTo, trail]);
  const targetFor = (item: InsertItem | undefined) => model.targets.get(item?.id ?? "");
  const pageFor = (item: InsertItem | undefined) => {
    const target = targetFor(item);
    return target?.kind === "pdf-page" ? mentionPage(target.locator) : undefined;
  };
  const onHighlight = useCallback((item: InsertItem | undefined) => {
    if (!pdfScope) setHighlightedFileId(previewFileId(item, model.targets.get(item?.id ?? "")));
  }, [model.targets, pdfScope]);
  const retryPreview = (id: string) => {
    if (pdfDocument?.id === id && pdfDocument.kind === "error") retry();
  };
  const browsePdf = (id: string, itemId: string) => {
    retryPreview(id);
    setPreviewOpen(false);
    setPdfScope({ id, query: props.query, itemId });
  };
  const onKey = (event: KeyboardEvent, item: InsertItem | undefined) => {
    const back = event.key === "Escape" || (event.key === "Tab" && event.shiftKey);
    if (pdfScope && (back || (event.key === "Backspace" && props.query === pdfScope.query))) {
      setReturnTo({ itemId: pdfScope.itemId, query: props.query });
      setPdfScope(null);
      return true;
    }
    const target = targetFor(item);
    if (previewOpen && target?.kind === "module" && back) {
      setPreviewOpen(false);
      return true;
    }
    if (event.key === "Tab") {
      if (pdfScope) return true;
      if (event.shiftKey) setTrail(current => current.slice(0, -1));
      else {
        const fileId = previewFileId(item, target);
        if (fileId && item?.id) browsePdf(fileId, item.id);
        else if (!previewOpen && target?.kind === "module") {
          setPreviewOpen(true);
        }
        else {
          const next = item?.id ? model.enter.get(item.id) : undefined;
          if (next) {
            setPreviewOpen(false);
            setTrail(next);
          }
        }
      }
      return true;
    }
    if (event.key === "Backspace" && !props.query && trail.length) { setTrail(current => current.slice(0, -1)); return true; }
    return false;
  };
  const preview = (item: InsertItem | undefined) => {
    const target = targetFor(item);
    const fileId = previewFileId(item, target);
    const file = pdf ?? catalog.files.find(file => file.id === fileId);
    const page = pageFor(item) ?? 1;
    if (!file && !(previewOpen && target?.kind === "module")) return null;
    const editorElement = props.editor.view.dom;
    const besideModule = file?.moduleId && (editorElement.closest<HTMLElement>("[data-pdf-note]")?.dataset.pdfNote ?? file.moduleId);
    const open = (destination: PdfDestination) => () => {
      if (!file) return;
      exitSuggestion(props.editor.view, mentionSuggestKey);
      const moduleId = destination === "beside" ? besideModule : file.moduleId;
      void openPdfDestination(navigate, destination, { id: file.id, moduleId, page })
        .catch(() => toast.error("Could not open PDF. Try again."));
    };
    return <section aria-label="Mention preview" className={file && IS_MAC ? "min-w-0 p-1" : "min-w-0 max-h-[min(12.25rem,var(--suggestion-max-height,12.25rem))] overflow-auto p-1"}>
      {file ? <PdfMentionPreview key={file.id} file={file} page={page} browsePages={!!pdf}
        editorElement={IS_MAC ? editorElement : undefined}
        destinations={IS_MAC ? { fullscreen: open("fullscreen"), beside: besideModule ? open("beside") : undefined, files: open("files") } : undefined}
        pdfDocument={pdfDocument?.id === file.id ? pdfDocument : undefined} />
        : target?.kind === "module" && <NoteMentionPreview id={target.id} editor={target.id === editingModule ? props.editor : undefined} />}
    </section>;
  };
  useImperativeHandle(ref, () => ({ onKeyDown: args => menu.current ? menu.current.onKeyDown(args) : onKey(args.event, undefined) }));
  if (!model.items.length && !pdf && catalog.loading) return null;
  const empty = model.items.length || (pdf && !pageCount) ? undefined : catalog.error ? "Could not load references" : "No matches";
  return <InsertMenu ref={menu} editor={props.editor} items={model.items} header={model.header} onKey={onKey} onHighlight={onHighlight} wide
    initialIndex={model.initialIndex} rangeSelectable={pdf ? item => pageFor(item) !== undefined : undefined}
    empty={empty} preview={preview}
    command={(item, anchor) => {
      if (item.id?.startsWith("pdf:")) {
        browsePdf(item.id.slice(4), item.id);
        return;
      }
      const from = pageFor(anchor);
      const to = pageFor(item);
      if (pdf && from && to && from !== to) {
        const locator = `${Math.min(from, to)}-${Math.max(from, to)}`;
        props.command({ ...item, run: (editor, range) => insertMention(editor, range, { kind: "file", id: pdf.id, nodeId: null, locator }) });
      } else props.command(item);
    }} />;
});
export const MentionSuggest = Extension.create({
  name: "mention-suggest", priority: 201,
  addProseMirrorPlugins() {
    let renderer: ReactRenderer<InsertMenuHandle, SuggestionProps<InsertItem, InsertItem>> | null = null;
    // Suggestion always dismisses itself on Escape. Give the preview first refusal.
    const previewKeys = new Plugin({ props: {
      handleKeyDown: (_view, event) => event.key === "Escape" && (renderer?.ref?.onKeyDown({ event }) ?? false),
    } });
    return [previewKeys, Suggestion<InsertItem, InsertItem>({ editor: this.editor, pluginKey: mentionSuggestKey, char: "@", allowSpaces: true,
      floatingUi: { middleware: [
        shift({ padding: 8 }),
        size({ padding: 8, apply({ availableHeight, elements }) {
          elements.floating.style.setProperty("--suggestion-max-height", `${Math.max(96, availableHeight - 32)}px`);
        } }),
      ] },
      // MentionMenu filters the warm catalog. Skip Suggestion’s async items lifecycle.
      minQueryLength: Infinity,
      allow: ({ state, range }) => {
        const resolved = state.doc.resolve(range.from);
        for (let depth = resolved.depth; depth > 0; depth--) if (["codeBlock", "mathBlock", "inlineMath"].includes(resolved.node(depth).type.name)) return false;
        return true;
      },
      command: ({ editor, range, props }) => props.run(editor, range, { insertImages: () => {} }),
      render: () => {
        let unmount: (() => void) | null = null;
        return {
          onStart: props => { renderer = new ReactRenderer(MentionMenu, { props, editor: props.editor, className: "z-50" }); unmount = props.mount?.(renderer.element) ?? null; },
          onUpdate: props => renderer?.updateProps(props),
          onKeyDown: props => renderer?.ref?.onKeyDown(props) ?? false,
          onExit: () => { unmount?.(); renderer?.destroy(); renderer = null; unmount = null; },
        };
      },
    })];
  },
});
export function MentionedIn({ target, onOpenChange }: { target: Target; onOpenChange?: (open: boolean) => void }) {
  const catalog = useCatalog();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const navigating = useRef(false);
  const sources = backlinks(catalog.notes, target);
  const module = catalog.notes.find(note => note.id === target.id);
  const title = target.kind === "file"
    ? catalog.files.find(file => file.id === target.id)?.name
    : target.kind === "heading"
      ? module?.note.headings.find(heading => heading.id === target.nodeId)?.title
      : module?.name;
  const fullLabel = mentionLabel(catalog.notes, catalog.files, target, catalog.bankItems);
  const label = `${sources.length} incoming ${sources.length === 1 ? "reference" : "references"}${title ? ` to ${title}` : ""}`;

  if (!sources.length && !open) return null;
  return <Popover.Root open={open} onOpenChange={next => {
    if (next) navigating.current = false;
    setOpen(next);
    onOpenChange?.(next);
  }}>
    <IconTooltip label={label} hint={target.kind === "heading" ? "Alt+F10" : undefined}><Popover.Trigger
      data-backlink-trigger=""
      aria-label={label}
      aria-keyshortcuts={target.kind === "heading" ? "Alt+F10" : undefined}
      className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >{sources.length > 99 ? "99+" : sources.length}</Popover.Trigger></IconTooltip>
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="end" sideOffset={8} collisionPadding={8} className="z-50">
        <Popover.Popup
          data-backlink-popover=""
          finalFocus={() => !navigating.current}
          className="floating-surface max-h-[min(24rem,60vh)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg bg-popover p-1.5 text-popover-foreground shadow-md outline-none"
        >
          <Popover.Title className="truncate px-2 pt-1 pb-1.5 text-xs text-muted-foreground">Linked to {fullLabel ?? "this reference"}</Popover.Title>
          {sources.map((source, index) => <button
            key={`${source.moduleId}:${source.mentionId}:${index}`}
            type="button"
            className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent focus-visible:text-accent-foreground"
            onClick={() => {
              navigating.current = true;
              setOpen(false);
              onOpenChange?.(false);
              jump.setState(() => ({ moduleId: source.moduleId, kind: "mention", id: source.mentionId }));
              void navigate({ to: "/$moduleId", params: { moduleId: source.moduleId } });
            }}
          >
            <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 break-words">{source.moduleName}{source.heading && <span className="text-muted-foreground"> › {source.heading}</span>}</span>
            <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          </button>)}
          {!sources.length && <p className="px-2 py-3 text-sm text-muted-foreground">No mentions</p>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
