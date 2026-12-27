import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import * as Y from "yjs";
import { useActiveEditor } from "./active-editor-context";
import { applySavedContent, noteContentQuery, reconcileContent, type GetContentResponse } from "./content";
import { pdfQuoteStore } from "./pending-pdf-quote";
import { parsePdfSource, type PdfRegion, type PdfSource } from "./pdf-quote";
import { applyPendingSaves, saveQueue, saveStatusStore } from "./saves";
import { orderedBlocks } from "./section-order";
import { useModules } from "./modules";
import { useDocumentOwnershipMoves } from "./use-documents";

type PdfQuoteUse = { moduleId?: string; quoteId: string; label: string };
export interface PdfQuoteRegion extends PdfRegion {
  uses: readonly PdfQuoteUse[];
}
export type PdfQuoteRegionsByPage = ReadonlyMap<number, readonly PdfQuoteRegion[]>;
type QuoteSource = { source: PdfSource; moduleId: string; quoteId: unknown; label: string };

function savedText(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) return node.toDelta().map((part: { insert?: unknown }) => typeof part.insert === "string" ? part.insert : "").join("");
  return node.toArray().map(child => child instanceof Y.XmlElement || child instanceof Y.XmlText ? savedText(child) : "").join("");
}

function regionKey(region: PdfRegion) {
  return `${region.x},${region.y},${region.width},${region.height}`;
}

// Reopening a PDF or typing in its sibling editor should not rebuild every
// closed Y.Doc. Keep only extracted links, for the lifetime of that query.
const indexed = new WeakMap<GetContentResponse, { moduleId: string; saved: GetContentResponse; sources: QuoteSource[] }>();

// A disposable reader only: never starts an editor, cleanup, or persistence.
function savedSources(moduleId: string, content: GetContentResponse | undefined) {
  if (!content) return [];
  let doc: Y.Doc | undefined;
  const sources: QuoteSource[] = [];
  let section = "Note", occurrence = 0;
  try {
    const pending = saveQueue.pending(moduleId);
    const saved = reconcileContent(moduleId, content);
    const cached = indexed.get(content);
    if (!pending.length && cached?.moduleId === moduleId && cached.saved.state === saved.state &&
        cached.saved.updates.length === saved.updates.length && saved.updates.every((update, i) => cached.saved.updates[i] === update)) {
      return cached.sources;
    }
    doc = new Y.Doc();
    applySavedContent(doc, saved);
    applyPendingSaves(doc, pending);
    if (doc.store.pendingStructs || doc.store.pendingDs) return [];
    const visit = (node: unknown) => {
      if (!(node instanceof Y.XmlElement)) return;
      if (node.nodeName === "heading") { section = savedText(node).trim() || "Untitled section"; occurrence = 0; }
      if (node.nodeName !== "image" && node.nodeName !== "inlineImage" && node.nodeName !== "pdfTextQuote") return;
      const source = parsePdfSource(node.getAttribute("pdfSource"));
      if (source) sources.push({ source, moduleId, quoteId: node.getAttribute(node.nodeName === "pdfTextQuote" ? "quoteId" : "imageId"), label: `${section}, quote ${++occurrence}` });
    };
    const root = doc.getXmlFragment("default");
    for (const block of orderedBlocks(root) ?? root.toArray()) {
      visit(block);
      if (block instanceof Y.XmlFragment) {
        for (const descendant of block.createTreeWalker(() => true)) visit(descendant);
      }
    }
    if (!pending.length) indexed.set(content, { moduleId, saved, sources });
    return sources;
  } catch {
    // A missing or damaged note must not prevent reading the PDF.
    return [];
  } finally {
    doc?.destroy();
  }
}

const combineNotes = (results: UseQueryResult<GetContentResponse>[]) => results.map(result => result.data);

/** Pages are one-based. Unchanged page arrays retain identity for memoized PDF pages. */
export function usePdfQuoteRegions(moduleId: string | null, documentId: string, paneModuleId?: string): PdfQuoteRegionsByPage {
  const crossModule = useDocumentOwnershipMoves();
  const { data: modules } = useModules({ enabled: crossModule });
  const { activeEditor } = useActiveEditor();
  const editor = activeEditor && (crossModule || activeEditor.moduleId === moduleId || activeEditor.moduleId === paneModuleId) &&
    activeEditor.isReady && !activeEditor.editor.isDestroyed
    ? activeEditor.editor : null;
  const editorModule = editor ? activeEditor?.moduleId : undefined;
  const subscribe = useCallback((notify: () => void) => {
    if (!editor) return () => {};
    editor.on("transaction", notify);
    return () => { editor.off("transaction", notify); };
  }, [editor]);
  const snapshot = useCallback(() => editor?.state.doc ?? null, [editor]);
  const editorDoc = useSyncExternalStore(subscribe, snapshot, snapshot);
  const noteIds = useMemo(() => [...new Set([
    ...(moduleId ? [moduleId] : []),
    ...(paneModuleId ? [paneModuleId] : []),
    ...(crossModule ? modules?.map(module => module.id) ?? [] : []),
  ])].filter(id => id !== editorModule), [moduleId, paneModuleId, crossModule, modules, editorModule]);
  const notes = useQueries({
    queries: noteIds.map(noteContentQuery),
    combine: combineNotes,
  });
  const saveStatus = useSelector(saveStatusStore, state => state);
  const pending = useSelector(pdfQuoteStore(paneModuleId ?? moduleId), state => state);
  const sources = useMemo(() => {
    const result = noteIds.flatMap((id, index) => savedSources(id, notes[index]));
    if (!editorDoc || !editorModule) return result;
    let section = "Note", occurrence = 0;
    editorDoc.descendants(node => {
      if (node.type.name === "heading") { section = node.textContent.trim() || "Untitled section"; occurrence = 0; }
      if (node.type.name !== "image" && node.type.name !== "inlineImage" && node.type.name !== "pdfTextQuote") return;
      const source = parsePdfSource(node.attrs.pdfSource);
      if (source) result.push({ source, moduleId: editorModule, quoteId: node.type.name === "pdfTextQuote" ? node.attrs.quoteId : node.attrs.imageId, label: `${section}, quote ${++occurrence}` });
    });
    return result;
  }, [editorDoc, editorModule, noteIds, notes, saveStatus]);
  const previous = useRef<PdfQuoteRegionsByPage>(new Map());
  return useMemo(() => {
    const pages = new Map<number, Map<string, PdfQuoteRegion>>();
    const drafts: QuoteSource[] = [];
    if (pending && (crossModule || pending.moduleId === moduleId || pending.moduleId === paneModuleId)) {
      const candidates = pending.kind === "image" ? [pending.source] : pending.parts.map(part => part.source);
      for (const candidate of candidates) {
        const source = parsePdfSource(candidate);
        if (source) drafts.push({ source, moduleId: pending.moduleId, quoteId: null, label: "" });
      }
    }
    for (const { source, quoteId, label, moduleId: noteId } of [...sources, ...drafts]) {
      if (source.documentId !== documentId) continue;
      let page = pages.get(source.page);
      if (!page) pages.set(source.page, page = new Map());
      const key = regionKey(source.region);
      const region = page.get(key) ?? { ...source.region, uses: [] };
      if (typeof quoteId === "string" && quoteId.trim() && !region.uses.some(use => use.quoteId === quoteId && (use.moduleId ?? moduleId) === noteId)) {
        const title = noteId !== moduleId && modules?.find(module => module.id === noteId)?.name;
        region.uses = [...region.uses, { quoteId, ...(noteId !== moduleId ? { moduleId: noteId } : {}), label: title ? `${title} / ${label}` : label }];
      }
      page.set(key, region);
    }
    const grouped = new Map<number, readonly PdfQuoteRegion[]>();
    for (const [page, regions] of pages) {
      const sorted = [...regions.entries()].sort(([a], [b]) => a.localeCompare(b));
      const old = previous.current.get(page);
      grouped.set(page, old?.length === sorted.length && sorted.every(([key, region], index) => regionKey(old[index]) === key && JSON.stringify(old[index].uses) === JSON.stringify(region.uses))
        ? old : sorted.map(([, region]) => region));
    }
    if (grouped.size === previous.current.size && [...grouped].every(([page, regions]) => previous.current.get(page) === regions)) {
      return previous.current;
    }
    previous.current = grouped;
    return grouped;
  }, [sources, pending, moduleId, documentId, paneModuleId, crossModule, modules]);
}
