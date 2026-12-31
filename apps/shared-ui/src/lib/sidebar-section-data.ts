import type { SidebarHeadingDepth } from "./store";
import type { JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { ProsemirrorBinding, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { applySavedContent, type GetContentResponse } from "./content";
import { applyPendingSaves, saveQueue } from "./saves";
import { outline, TOC_ID_ATTRIBUTE, UNTITLED_SECTION } from "./outline";
import { sectionFocusKey } from "./section-focus";
import { headingNumbers, numberHeadings } from "./heading-numbering";
import { legacySectionId, orderedBlocks, orderedNoteJSON, sectionBlockAt } from "./section-order";
import { isNoteFromNewerVersion } from "./editor-schema";

export type SectionTarget = { kind: "heading"; id: string } | { kind: "legacy-heading"; itemId: Y.ID };
export type SidebarSection = { target: SectionTarget; key: string; title: string; number: string; sectionNumber: string; level: number };
export type SidebarTarget = SectionTarget | { kind: "document" } | { kind: "add" };

function sectionTarget(id: string | null, getItem: () => unknown): SectionTarget | null {
  if (id) return { kind: "heading", id };
  const item = getItem();
  if (!(item instanceof Y.XmlElement)) return null;
  // Anchor to the heading element itself, independent of its text or neighbours.
  const { type: itemId } = Y.createRelativePositionFromTypeIndex(item, 0, -1);
  return itemId ? { kind: "legacy-heading", itemId } : null;
}

function sectionKey(target: SectionTarget) {
  return target.kind === "heading" ? target.id : legacySectionId(target.itemId);
}

export function editorFragment(state: EditorState) {
  const binding: unknown = ySyncPluginKey.getState(state)?.binding;
  return binding instanceof ProsemirrorBinding ? binding.type : null;
}

function showsLevel(level: number, depth: SidebarHeadingDepth) {
  return depth === "all" || level <= depth;
}

export function focusedSidebarSection(state: EditorState, depth: SidebarHeadingDepth = 1) {
  const pos = sectionFocusKey.getState(state);
  // If the focused heading is hidden, highlight its nearest visible parent.
  if (pos == null) return null;
  const chapter = outline(state.doc).find(item => item.pos === pos);
  const visible = chapter && (showsLevel(chapter.level, depth)
    ? chapter : [...chapter.ancestors].reverse().find(item => showsLevel(item.level, depth)));
  if (!visible) return null;
  const target = sectionTarget(visible.id, () => {
    const root = editorFragment(state);
    return root && sectionBlockAt(root, state.doc.resolve(visible.pos).index());
  });
  return target ? sectionKey(target) : null;
}

export function liveSidebarSections(live: Node, fragment: Y.XmlFragment | null, depth: SidebarHeadingDepth = 1): SidebarSection[] {
  const numbers = headingNumbers(live, true);
  const sectionNumbers = headingNumbers(live, false);
  return outline(live).filter(item => showsLevel(item.level, depth)).flatMap(item => {
    const target = sectionTarget(item.id, () => fragment && sectionBlockAt(fragment, live.resolve(item.pos).index()));
    return target ? [{ target, key: sectionKey(target), title: item.title, number: numbers.get(item.pos) ?? "", sectionNumber: sectionNumbers.get(item.pos) ?? "", level: item.level }] : [];
  });
}

export function savedSidebarSections(moduleId: string, savedContent: GetContentResponse, depth: SidebarHeadingDepth = 1) {
  const doc = new Y.Doc();
  try {
    applySavedContent(doc, savedContent);
    applyPendingSaves(doc, saveQueue.pending(moduleId));
    return sidebarSectionsFromDoc(doc, depth);
  } finally { doc.destroy(); }
}

export function sidebarSectionsFromDoc(doc: Y.Doc, depth: SidebarHeadingDepth = 1) {
  if (doc.store.pendingStructs || doc.store.pendingDs) return { kind: "incomplete" } as const;
  if (isNoteFromNewerVersion(doc)) return { kind: "newer" } as const;
  const saved: JSONContent = orderedNoteJSON(doc);
  const content = saved.content ?? [];
  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();
  // The editor's TOC repairs duplicate IDs across the whole document.
  // Use Yjs identity whenever that repair could change a sidebar target.
  function collectIds(node: JSONContent) {
    if (node.type === "heading") {
      const id = node.attrs?.[TOC_ID_ATTRIBUTE];
      if (typeof id === "string" && id) {
        if (seenIds.has(id)) duplicateIds.add(id);
        seenIds.add(id);
      }
    }
    node.content?.forEach(collectIds);
  }
  collectIds(saved);
  const headings = content.flatMap((node, pos) => {
    if (node.type !== "heading") return [];
    const attr = node.attrs?.[TOC_ID_ATTRIBUTE];
    const id = typeof attr === "string" && attr ? attr : null;
    return [{ node, pos, level: Number(node.attrs?.level), id, numbersSection: node.attrs?.numberSection === true }];
  });
  const numbers = numberHeadings(headings, true);
  const sectionNumbers = numberHeadings(headings, false);
  const text = (item: JSONContent): string => item.text ?? (item.content ?? []).map(text).join("");
  const root = doc.getXmlFragment("default");
  const blocks = orderedBlocks(root) ?? root.toArray();
  const sections = headings.filter(({ level }) => showsLevel(level, depth)).flatMap(({ node, pos, id, level }) => {
    const target = sectionTarget(id && !duplicateIds.has(id) ? id : null, () => blocks[pos]);
    return target ? [{ target, key: sectionKey(target), title: text(node).trim() || UNTITLED_SECTION, number: numbers.get(pos) ?? "", sectionNumber: sectionNumbers.get(pos) ?? "", level }] : [];
  });
  return { kind: "ready", sections } as const;
}

export function resolveSidebarSection(state: EditorState, target: SectionTarget) {
  const headings = outline(state.doc);
  const binding: unknown = ySyncPluginKey.getState(state)?.binding;
  let legacyNode: unknown;
  if (target.kind === "legacy-heading" && binding instanceof ProsemirrorBinding) {
    const anchor = new Y.RelativePosition(target.itemId, null, null);
    const resolved = Y.createAbsolutePositionFromRelativePosition(anchor, binding.doc, false);
    if (resolved?.type instanceof Y.XmlElement && resolved.type.parent === binding.type) {
      legacyNode = binding.mapping.get(resolved.type);
    }
  }
  return target.kind === "heading"
    ? headings.find(item => item.id === target.id)
    : headings.find(item => state.doc.nodeAt(item.pos) === legacyNode);
}
