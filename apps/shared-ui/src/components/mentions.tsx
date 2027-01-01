import { documentName } from "@/lib/pdf-state";
import { documentKinds } from "@/lib/document-kinds";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { Popover } from "@base-ui/react/popover";
import { FileText, ArrowUpRight } from "lucide-react";
import { createContext, useContext, useCallback, useEffect, useMemo, useState, useRef, forwardRef, useImperativeHandle, type ReactNode } from "react";
import { NodeViewWrapper, ReactNodeViewRenderer, ReactRenderer, useEditorState, type NodeViewProps } from "@tiptap/react";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { suggestionLayout } from "./suggestion-layout";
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
import { IS_IOS, IS_MAC } from "@/lib/platform";
import { useEditorHost } from "@/lib/editor-host-context";
import { openPdfPane, requestPdfPage } from "@/lib/pdf-pane";
import { openPdfDestination, type PdfDestination } from "@/lib/pdf-destinations";
import { toast } from "sonner";
import { menuRowClass, surfaceClass } from "./ui/surface";
import { NoteMentionPreview, PdfMentionPreview, usePdfMentionDocument } from "./mention-preview";
import { InsertMenu, type InsertMenuHandle, type InsertItem } from "./insert-menu";

type Target = NonNullable<ReturnType<typeof mentionTarget>>;
const EMPTY_FILES: DocumentRecord[] = [];
const MAX_MENTION_RESULTS = 100;
const mentionSuggestKey = new PluginKey<{ active: boolean; range: Range; query: string | null }>("mention-suggest");
type DrillReturn = { scope: MentionScope | null; query: string; itemId: string };
type MentionScope = {
  trail: string[];
  pdfId?: string;
  label: string;
  parent: DrillReturn;
};
type MentionDrill = { scope: MentionScope | null; returnTo?: DrillReturn };
const mentionDrillKey = new PluginKey<MentionDrill | null>("mention-drill");

const mentionDrill = new Plugin<MentionDrill | null>({
  key: mentionDrillKey,
  state: {
    init: () => null,
    apply(transaction, previous, oldState, state) {
      const suggestion = mentionSuggestKey.getState(state);
      if (!suggestion?.active) return null;
      const next = transaction.getMeta(mentionDrillKey) as MentionDrill | undefined;
      if (next) return next;
      const before = mentionSuggestKey.getState(oldState);
      if (!previous || !before?.active) return null;
      const trigger = transaction.mapping.mapResult(before.range.from, 1);
      if (trigger.deleted || trigger.pos !== suggestion.range.from) return null;
      if (previous.returnTo && suggestion.query !== before.query) {
        return previous.scope ? { scope: previous.scope } : null;
      }
      return previous;
    },
  },
  props: {
    decorations(state) {
      const scope = mentionDrillKey.getState(state)?.scope;
      const suggestion = mentionSuggestKey.getState(state);
      if (!scope || !suggestion?.active) return null;
      return DecorationSet.create(state.doc, [
        Decoration.widget(suggestion.range.from + 1, () => {
          const path = document.createElement("span");
          path.contentEditable = "false";
          path.className = "text-muted-foreground whitespace-pre-wrap";
          path.textContent = `${scope.label} › `;
          return path;
        }, { side: -1, key: scope.label }),
      ]);
    },
  },
});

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
export function useCatalog() {
  const value = useContext(Context);
  if (!value) throw new Error("MentionProvider missing");
  return value;
}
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
    if (target.kind !== "module") setModulePage(target.id, "notes");
    jump.setState(() => target.nodeId ? { moduleId: target.id, kind, id: target.nodeId } : null);
    void navigate({ to: "/$moduleId", params: { moduleId: target.id } });
  };
}
export function MentionNavigation({ editor, moduleId, ready }: { editor: Editor | null; moduleId: string; ready: boolean }) {
  const request = useSelector(jump, state => state);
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
/** A mention outside a note keeps `fallback` as text once its target is gone. */
export function MentionLink({ target, fallback, inline, tabIndex = 0 }: { target: Target | null; fallback?: string; inline?: boolean; tabIndex?: number }) {
  const catalog = useCatalog();
  const open = useOpenReference();
  const { isNative } = useEditorHost();
  const label = target ? mentionLabel(catalog.notes, catalog.files, target, catalog.bankItems) : undefined;
  if (!label && fallback && !catalog.loading) return <span>@{fallback}</span>;
  const shown = label ?? fallback ?? (catalog.loading ? "Loading…" : "Reference unavailable");
  const follow = (event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
    if (isNative || !target || !label) return;
    const fullScreen = IS_MAC ? event.metaKey : event.ctrlKey;
    const moduleId = event.currentTarget.closest<HTMLElement>("[data-pdf-note]")?.dataset.pdfNote;
    const assigned = catalog.files.some(file => file.id === target.id && file.moduleId !== null);
    open(target, fullScreen || !assigned ? undefined : moduleId);
  };
  const props = {
    "data-mention": isNative ? "" : undefined, "data-target": isNative ? JSON.stringify(target) : undefined,
    onMouseDown: (event: React.MouseEvent) => event.preventDefault(), onClick: follow, title: shown,
  };
  if (inline) return <span {...props} role="button" tabIndex={label ? tabIndex : -1} aria-disabled={label ? undefined : true} onKeyDown={event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    follow(event);
  }}>@{shown}</span>;
  return <button type="button" {...props} disabled={!label}>@{shown}</button>;
}
function MentionChip({ node }: NodeViewProps) {
  return <NodeViewWrapper as="span" className="mention-chip" contentEditable={false}><MentionLink target={mentionTarget(node.attrs.target)} /></NodeViewWrapper>;
}
export const MentionView = Mention.extend({ addNodeView: () => ReactNodeViewRenderer(MentionChip) });

function InlineMentionChip({ node }: NodeViewProps) {
  return <NodeViewWrapper as="span" className="mention-chip" contentEditable={false}><MentionLink inline target={mentionTarget(node.attrs.target)} /></NodeViewWrapper>;
}
/** The message box's mentions, which wrap with the text. */
export const InlineMentionView = Mention.extend({ addNodeView: () => ReactNodeViewRenderer(InlineMentionChip, { as: "span" }) });

function insertMention(editor: Editor, range: Range, target: MentionTarget) {
  editor.chain().focus().insertContentAt(range, [
    { type: "mention", attrs: { target, mentionId: crypto.randomUUID() } },
    { type: "text", text: " " },
  ]).run();
}

type MentionMenuProps = SuggestionProps<InsertItem, InsertItem> & { moduleId: string };
const MentionMenu = forwardRef<InsertMenuHandle, MentionMenuProps>((props, ref) => {
  const catalog = useCatalog();
  const navigate = useNavigate();
  const menu = useRef<InsertMenuHandle>(null);
  const drill = useEditorState({ editor: props.editor, selector: ({ editor }) => mentionDrillKey.getState(editor.state) });
  const scope = drill?.scope;
  const returnTo = drill?.returnTo;
  const pdf = catalog.files.find(file => file.id === scope?.pdfId);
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
    const notes = [...catalog.notes].sort((a, b) => Number(b.id === props.moduleId) - Number(a.id === props.moduleId));
    const terms = props.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const query = terms.join(" ");
    const searching = terms.length > 0;
    const matches = (path: string[]) => { const text = path.join(" / ").toLocaleLowerCase(); return terms.every(term => text.includes(term)); };
    const trail = scope?.trail;
    const moduleId = trail?.[0];
    const parent = trail && trail.length > 1 ? trail[trail.length - 1] : null;
    const enter = new Map<string, { trail: string[]; label: string }>();
    const candidates: (Pick<InsertItem, "title" | "group" | "icon" | "label" | "detail" | "expandable"> & {
      id: string;
      target?: MentionTarget;
    })[] = [];
    let initialIndex = 0;
    const maxResults = MAX_MENTION_RESULTS + Number(!!pdf);
    if (pdf) {
      const prefix = query.replace(/^p(?:age)?[. ]*/, "");
      const wholeDocumentTitle = "Whole document";
      candidates.push({ id: `whole:${pdf.id}`, title: wholeDocumentTitle, group: "",
        label: <span className="flex items-center gap-1.5 font-medium">
          <documentKinds.pdf.icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{wholeDocumentTitle}</span>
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
      if (moduleId && note.id !== moduleId) continue;
      if (!moduleId && matches([note.name])) {
        const expandable = note.note.headings.length > 0;
        candidates.push({ id: `module:${note.id}`, title: note.name, group: "", expandable, target: { kind: "module", id: note.id, nodeId: null, locator: null } });
        if (expandable) enter.set(`module:${note.id}`, { trail: [note.id], label: note.name });
      }
      if (!moduleId && !searching) continue;
      const byId = new Map(note.note.headings.map(heading => [heading.id, heading]));
      const parents = new Set(note.note.headings.map(heading => heading.parentId));
      // Section ids from the module's top down to (and including) a section.
      const chain = (id: string) => { const ids: string[] = []; for (let at = byId.get(id); at && ids.length < 50; at = at.parentId ? byId.get(at.parentId) : undefined) ids.unshift(at.id); return ids; };
      for (const heading of note.note.headings) {
        const path = [note.name, ...(heading.path ?? [])];
        if (searching ? !matches([...path, heading.title]) : parent ? heading.parentId !== parent : (heading.path ?? []).length > 0) continue;
        if (searching && parent && !chain(heading.id).slice(0, -1).includes(parent)) continue;
        const id = `heading:${note.id}:${heading.id}`;
        const expandable = parents.has(heading.id);
        candidates.push({ id, title: heading.title, group: "", expandable, ...(searching ? { detail: path.join(" / ") } : {}), target: { kind: "heading", id: note.id, nodeId: heading.id, locator: null } });
        if (expandable) {
          const ids = chain(heading.id);
          enter.set(id, { trail: [note.id, ...ids], label: [note.name, ...ids.map(id => byId.get(id)?.title)].join(" / ") });
        }
      }
    }
    if (!scope) {
      const files = catalog.files.filter(file => matches([file.name]));
      for (const file of files) candidates.push({ id: `file:${file.id}`, title: documentName(file.name), icon: documentKinds[file.kind].icon, group: "Files", expandable: file.kind === "pdf", target: { kind: "file", id: file.id, nodeId: null, locator: null } });
      for (const note of notes) for (const image of note.note.images) {
        if (matches([note.name, image.title, "image"])) candidates.push({
          id: `image:${note.id}:${image.id}`, title: image.title, detail: note.name, group: "Images",
          target: { kind: "image", id: note.id, nodeId: image.id, locator: null },
        });
      }
      for (const file of catalog.files) if (file.kind === "pdf" && matches([file.name, "pdf pages"])) candidates.push({
        id: `pdf:${file.id}`, title: `${documentName(file.name)} pages`, group: "PDF pages", icon: documentKinds.pdf.icon, expandable: true,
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
    const ranked = searching && !pdf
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
    if (returnTo?.query === props.query) {
      initialIndex = Math.max(0, items.findIndex(item => item.id === returnTo.itemId));
    }
    return { items, enter, targets, initialIndex };
  }, [catalog.notes, catalog.files, catalog.bankItems, pageCount, pdf, props.moduleId, props.query, returnTo, scope]);
  const targetFor = (item: InsertItem | undefined) => model.targets.get(item?.id ?? "");
  const pageFor = (item: InsertItem | undefined) => {
    const target = targetFor(item);
    return target?.kind === "pdf-page" ? mentionPage(target.locator) : undefined;
  };
  const onHighlight = useCallback((item: InsertItem | undefined) => {
    if (!scope?.pdfId) setHighlightedFileId(previewFileId(item, model.targets.get(item?.id ?? "")));
  }, [model.targets, scope?.pdfId]);
  const retryPreview = (id: string) => {
    if (pdfDocument?.id === id && pdfDocument.kind === "error") retry();
  };
  const changeScope = (next: MentionDrill, query: string) => {
    const { view, state } = props.editor;
    const suggestion = mentionSuggestKey.getState(state);
    if (!suggestion?.active) return;
    const { from, to } = suggestion.range;
    const transaction = state.tr;
    if (query !== suggestion.query) {
      transaction.insertText(query, from + 1, to);
      transaction.setSelection(TextSelection.create(transaction.doc, from + 1 + query.length));
    }
    view.dispatch(transaction.setMeta(mentionDrillKey, next));
  };
  const enterScope = (next: Omit<MentionScope, "parent">, itemId: string) => {
    setPreviewOpen(false);
    changeScope({ scope: { ...next, parent: { scope: scope ?? null, itemId, query: props.query } } }, "");
  };
  const browsePdf = (id: string, itemId: string) => {
    const file = catalog.files.find(file => file.id === id && file.kind === "pdf");
    if (!file) return;
    retryPreview(id);
    enterScope({ pdfId: id, trail: [], label: documentName(file.name) }, itemId);
  };
  const onKey = (event: KeyboardEvent, item: InsertItem | undefined) => {
    if (event.isComposing || event.keyCode === 229) return false;
    const back = event.key === "Escape" || (event.key === "Tab" && event.shiftKey);
    const target = targetFor(item);
    if (previewOpen && target?.kind === "module" && back) {
      setPreviewOpen(false);
      return true;
    }
    if (scope && ((event.key === "Tab" && event.shiftKey) || (pdf && back) ||
      (event.key === "Backspace" && !props.query))) {
      const { parent } = scope;
      setPreviewOpen(false);
      changeScope({ scope: parent.scope, returnTo: parent }, parent.query);
      return true;
    }
    if (event.key !== "Tab") return false;
    if (pdf || event.shiftKey) return true;
    const fileId = previewFileId(item, target);
    if (fileId && item?.id) browsePdf(fileId, item.id);
    else if (!previewOpen && target?.kind === "module") setPreviewOpen(true);
    else if (item?.id) {
      const next = model.enter.get(item.id);
      if (next) enterScope(next, item.id);
    }
    return true;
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
    return <section aria-label="Mention preview" className={file && !IS_IOS ? "min-w-0 p-1" : "min-w-0 max-h-[min(12.25rem,var(--suggestion-max-height,12.25rem))] overflow-auto p-1"}>
      {file ? <PdfMentionPreview key={file.id} file={file} page={page} browsePages={!!pdf}
        editorElement={!IS_IOS ? editorElement : undefined}
        destinations={!IS_IOS ? { fullscreen: open("fullscreen"), beside: besideModule ? open("beside") : undefined, files: open("files") } : undefined}
        pdfDocument={pdfDocument?.id === file.id ? pdfDocument : undefined} />
        : target?.kind === "module" && <NoteMentionPreview id={target.id} editor={target.id === props.moduleId ? props.editor : undefined} />}
    </section>;
  };
  useImperativeHandle(ref, () => ({ onKeyDown: args => menu.current ? menu.current.onKeyDown(args) : onKey(args.event, undefined) }));
  if (!model.items.length && !pdf && catalog.loading) return null;
  const empty = model.items.length || (pdf && !pageCount) ? undefined : catalog.error ? "Could not load references" : "No matches";
  return <InsertMenu ref={menu} editor={props.editor} items={model.items} onKey={onKey} onHighlight={onHighlight} wide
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
export const mentionMenuOpen = (editor: Editor) => !!mentionSuggestKey.getState(editor.state)?.active;
export const MentionSuggest = Extension.create<{ moduleId: string | (() => string) }>({
  name: "mention-suggest", priority: 201,
  addOptions: () => ({ moduleId: "" }),
  addProseMirrorPlugins() {
    const { moduleId } = this.options;
    let renderer: ReactRenderer<InsertMenuHandle, MentionMenuProps> | null = null;
    // Suggestion always dismisses itself on Escape. Give the preview first refusal.
    const previewKeys = new Plugin({ props: {
      handleKeyDown: (_view, event) => event.key === "Escape" && (renderer?.ref?.onKeyDown({ event }) ?? false),
    } });
    return [previewKeys, Suggestion<InsertItem, InsertItem>({ editor: this.editor, pluginKey: mentionSuggestKey, char: "@", allowSpaces: true,
      // Reserve the outer menu and the PDF preview's own padding.
      ...suggestionLayout(this.editor, 16),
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
          onStart: props => { renderer = new ReactRenderer(MentionMenu, { props: { ...props, moduleId: typeof moduleId === "function" ? moduleId() : moduleId }, editor: props.editor, className: "z-50" }); renderer.element.setAttribute("data-mention-menu", ""); unmount = props.mount?.(renderer.element) ?? null; },
          onUpdate: props => renderer?.updateProps(props),
          onKeyDown: props => renderer?.ref?.onKeyDown(props) ?? false,
          onExit: () => { unmount?.(); renderer?.destroy(); renderer = null; unmount = null; },
        };
      },
    }), mentionDrill];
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
          className={`${surfaceClass} max-h-[min(24rem,60vh,var(--available-height))] w-max min-w-[min(12rem,var(--available-width))] max-w-[min(24rem,var(--available-width))] overflow-y-auto overscroll-contain p-1 outline-none`}
        >
          <Popover.Title className="truncate px-2 pt-1 pb-1.5 text-xs text-muted-foreground">Linked to {fullLabel ?? "this reference"}</Popover.Title>
          {sources.map((source, index) => <button
            key={`${source.moduleId}:${source.mentionId}:${index}`}
            type="button"
            className={menuRowClass}
            title={source.heading ? `${source.moduleName} › ${source.heading}` : source.moduleName}
            onClick={() => {
              navigating.current = true;
              setOpen(false);
              onOpenChange?.(false);
              setModulePage(source.moduleId, "notes");
              jump.setState(() => ({ moduleId: source.moduleId, kind: "mention", id: source.mentionId }));
              void navigate({ to: "/$moduleId", params: { moduleId: source.moduleId } });
            }}
          >
            <FileText className="text-muted-foreground" />
            <span className="flex min-w-0 flex-1 items-center gap-1">
              <span className="truncate">{source.moduleName}</span>
              {source.heading && <>
                <span className="shrink-0 text-muted-foreground">›</span>
                <span className="truncate text-muted-foreground">{source.heading}</span>
              </>}
            </span>
            <ArrowUpRight className="text-muted-foreground" />
          </button>)}
          {!sources.length && <p className="px-2 py-3 text-sm text-muted-foreground">No mentions</p>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
