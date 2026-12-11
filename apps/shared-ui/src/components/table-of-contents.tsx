import { useEditorHost } from "@/lib/editor-host-context";
import { beginHostNavigation, editorHost } from "@/lib/editor-host";
import { TOC_ID_ATTRIBUTE, outlineBlocks } from "../lib/outline.ts";
import { headingNumbers } from "@/lib/heading-numbering";
import {
  useCallback,
  useEffect,
  useMemo,
} from "react";
import type { Editor } from "@tiptap/core";
import type {
  TableOfContentData,
  TableOfContentDataItem,
} from "@tiptap/extension-table-of-contents";
import type { Node as PMNode } from "@tiptap/pm/model";
import { useEditorState } from "@tiptap/react";
import { createStore, useSelector } from "@tanstack/react-store";
import { renderLatex } from "@/lib/latex-render";
import { ChevronRight, Maximize2, Scan } from "lucide-react";
import { getFocusedSectionRange, showWholeNote } from "@/lib/section-focus";
import { getFoldedRanges } from "@/lib/heading-fold";
import { TableOfContentsView } from "./table-of-contents-view";
import { appStore } from "@/lib/store";

export type TocStore = ReturnType<typeof createTocStore>;

export function createTocStore() {
  return createStore<TableOfContentData>([]);
}

// Headings keep inline math as raw LaTeX, so render it like the editor does.
export function headingTitleHtml(node: PMNode) {
  const parts: string[] = [];
  node.forEach((child) => {
    if (child.type.name === "inlineMath") {
      const source = child.textContent.replace(/\u200b/g, "");
      try {
        parts.push(renderLatex(source));
      } catch {
        // KaTeX still throws on some input, e.g. very deep nesting.
        parts.push(escapeText(source));
      }
    } else if (child.isText) {
      parts.push(escapeText(child.text ?? ""));
    }
  });
  return parts.join("");
}
function escapeText(text: string) {
  const span = document.createElement("span");
  span.textContent = text;
  return span.innerHTML;
}
export function HeadingTitle({ node }: { node: PMNode }) {
  const html = useMemo(() => headingTitleHtml(node), [node]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function DesktopTableOfContents({
  editor,
  store,
  numbered = false,
}: {
  editor: Editor | null;
  store: TocStore;
  numbered?: boolean;
}) {
  const showBlocks = useSelector(appStore, (state) => state.foldableBlocksInOutline);
  const doc = useEditorState({ editor, selector: ({ editor }) => numbered || showBlocks ? editor?.state.doc : null, equalityFn: Object.is });
  const numberMap = useMemo(() => numbered && doc ? headingNumbers(doc) : new Map<number, string>(), [doc, numbered]);
  const numberAt = (pos: number) => numbered ? `${numberMap.get(pos) ?? ""} ` : "";
  const allItems = useSelector(store, (state) => state);
  // Focus changes don't touch the document, so the TOC extension won't report them.
  const focusRange = useEditorState({
    editor,
    selector: ({ editor }) => {
      const range = editor ? getFocusedSectionRange(editor.state) : null;
      return range ? `${range.from}:${range.to}` : null;
    },
  });
  // Folding doesn't touch the document either. Serialised so equal folds compare equal.
  const foldedRanges = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor ? JSON.stringify(getFoldedRanges(editor.state)) : "[]",
  });
  const folded = useMemo(
    () =>
      JSON.parse(foldedRanges ?? "[]") as ReturnType<typeof getFoldedRanges>,
    [foldedRanges],
  );
  const foldedHeadings = useMemo(() => new Set(folded.map(range => range.heading)), [folded]);
  // Headings inside a folded section are hidden in the editor, so leave them out
  // here too; their folded heading is marked instead.
  const items = useMemo(() => {
    const [from, to] = focusRange?.split(":").map(Number) ?? [];
    // Both the outline and folded ranges are in document order. Sweep once,
    // rather than searching every fold for every heading.
    let rangeIndex = 0;
    return allItems.filter(item => {
      while (rangeIndex < folded.length && folded[rangeIndex].to <= item.pos) rangeIndex++;
      const range = folded[rangeIndex];
      return (!focusRange || (item.pos >= from && item.pos < to))
        && !(range && item.pos >= range.from && item.pos < range.to);
    });
  }, [allItems, focusRange, folded]);
  const blocks = useMemo(() => {
    if (!showBlocks || !doc) return [];
    const [from, to] = focusRange?.split(":").map(Number) ?? [];
    return outlineBlocks(doc).filter(block =>
      (!focusRange || (block.pos >= from && block.pos < to)) &&
      !folded.some(range => block.pos >= range.from && block.pos < range.to));
  }, [showBlocks, doc, focusRange, folded]);
  const shallowLevels = useMemo(() => [...new Set(items.map(item => item.originalLevel))].sort((a, b) => a - b).slice(0, 2), [items]);
  const minLevel = shallowLevels[0];
  const roots = useMemo(() => items.filter(item => item.originalLevel === minLevel), [items, minLevel]);
  const sectionAt = (pos: number) => {
    let low = 0, high = roots.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (roots[middle].pos <= pos) low = middle + 1;
      else high = middle;
    }
    return roots[low - 1];
  };
  // Publish a section identity, not the cursor offset. In-section selections
  // must not rebuild the rail or recreate its layout observer.
  const selectionRootId = useEditorState({
    editor,
    selector: ({ editor }) => editor ? sectionAt(editor.state.selection.from)?.id ?? null : null,
  });
  function toggleFocus(item: TableOfContentDataItem) {
    if (!editor) return;
    const heading = editor.view.nodeDOM(item.pos);
    if (!(heading instanceof HTMLElement)) return;
    if (getFocusedSectionRange(editor.state)?.from === item.pos) {
      showWholeNote(editor, heading);
    } else {
      const container = editorHost.scrollContainer(editor.view.dom);
      if (container) beginHostNavigation(container);
      editor.chain().setTextSelection(item.pos + 1).showSection(item.pos).run();
      heading.scrollIntoView({ behavior: "instant", block: "start" });
    }
  }
  // A block belongs to the heading above it, up to the next heading.
  function renderBlockRows(item: TableOfContentDataItem, hovered: TableOfContentDataItem, closePopup: () => void) {
    const level = Math.max(0, item.originalLevel - hovered!.originalLevel) + 1;
    return blocks.filter((block) => block.headingPos === item.pos).map((block) =>
      <button key={`block:${block.pos}`} type="button" className="toc-item toc-block"
        aria-label={block.title.textContent || "Untitled block"}
        style={{ paddingLeft: `${0.5 + level * 0.625}rem` }}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const element = editor?.view.nodeDOM(block.pos);
          if (element instanceof Element) element.scrollIntoView({ behavior: "smooth", block: "start" });
          closePopup();
        }}>
        <span className="toc-item-title"><ChevronRight className="toc-block-icon" aria-hidden="true" />
          {block.title.childCount ? <HeadingTitle node={block.title} /> : "Untitled block"}</span>
      </button>);
  }

  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.storage.tableOfContents.scrollHandler();
  }, [editor, focusRange, foldedRanges]);
  const scrollContainer = useCallback(() => editor ? editorHost.scrollContainer(editor.view.dom) : null, [editor]);
  if (!editor) return null;
  return <TableOfContentsView items={items} selectionRootId={selectionRootId ?? null}
    resetKey={`${focusRange}:${foldedRanges}`} scrollContainer={scrollContainer}
    label={item => numberAt(item.pos) + item.textContent}
    title={item => <>{numberAt(item.pos)}<HeadingTitle node={item.node} /></>}
    isFolded={item => foldedHeadings.has(item.pos)}
    onNavigate={item => {
      const heading = editor.view.dom.querySelector<HTMLElement>(`[${TOC_ID_ATTRIBUTE}="${CSS.escape(item.id)}"]`) ?? item.dom;
      heading.scrollIntoView({ behavior: "smooth", block: "start" });
    }}
    focusAction={item => {
      const focused = focusRange?.split(":")[0] === String(item.pos);
      return { label: `${focused ? "Unfocus" : "Focus on"} ${item.textContent}`,
        title: focused ? "Show whole note" : "Focus on this section", pressed: focused,
        icon: focused ? <Maximize2 /> : <Scan />, run: () => toggleFocus(item) };
    }}
    blockRows={renderBlockRows} />;
}

export function TableOfContents(props: { editor: Editor | null; store: TocStore; numbered?: boolean }) {
  const host = useEditorHost();
  return host.isNative ? null : <DesktopTableOfContents {...props} />;
}
