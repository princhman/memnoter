import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEditorState } from "@tiptap/react";
import { undo as yUndo, yUndoPluginKey } from "@tiptap/y-tiptap";
import { ChevronDown, ChevronRight, Ellipsis, ListOrdered, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { MiddleTruncate } from "./middle-truncate";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu";
import { editorFragment, liveSidebarSections, resolveSidebarSection, type SidebarSection } from "@/lib/sidebar-section-data";
import { getFoldedIds, getFoldedRanges } from "@/lib/heading-fold";
import { headingId, outline } from "@/lib/outline";
import { placeChapter } from "@/lib/section-order";
import { sectionNumberingSwitch, shownNumber } from "@/lib/heading-numbering";
import { reorderSidebarSection } from "@/lib/section-reorder";
import { editorHost } from "@/lib/editor-host";

// `over` is the row under the pointer, if any.
type Drop = { key: string; edge: "before" | "after" | "inside"; level: number; over?: string; top: number; left: number; width: number };
type Drag = { key: string; title: string; number?: string; startX: number; startY: number; x: number; y: number; width: number; moved: boolean };

const DRAG_THRESHOLD = 4;
// Unfolded sections per note, kept while the app runs.
const openSections = new Map<string, Set<string>>();

// The row look of Review's "Review one part" list (`review-home.tsx`).
const rowClass = "flex min-h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const foldRowClass = "flex min-w-0 flex-1 rounded-md hover:bg-muted/50";
const foldClass = "flex w-6 shrink-0 self-stretch items-center justify-center rounded-l-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-3.5";
const actionClass = "absolute inset-y-0 right-0 my-auto flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-fine:opacity-0 group-hover/contents-row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [&_svg]:size-4";

// Worked out as the menu opens: the list is not redrawn for every switch.
function NumberingItem({ editor, section, Item }: { editor: Editor; section: SidebarSection; Item: typeof DropdownMenuItem | typeof ContextMenuItem }) {
  const current = () => {
    const heading = resolveSidebarSection(editor.state, section.target);
    return heading ? sectionNumberingSwitch(editor.state, heading.pos) : null;
  };
  const [title] = useState(() => current()?.title);
  return title && <Item onClick={() => {
    const action = current();
    if (editor.isEditable && action?.title === title) action.run(editor.view);
  }}><ListOrdered />{title}</Item>;
}

/** A note's whole-note view as a table of contents: open a section to read and edit it on its own. */
export function NoteContentsPage({ editor, moduleId, numbered }: { editor: Editor; moduleId: string; numbered?: boolean }) {
  const sections = useEditorState({
    editor,
    selector: ({ editor }) => editor ? liveSidebarSections(editor.state.doc, editorFragment(editor.state), "all") : [],
    equalityFn: (a, b) => !!b && a.length === b.length && a.every((item, index) =>
      item.key === b[index].key && item.title === b[index].title && item.level === b[index].level && item.number === b[index].number && item.sectionNumber === b[index].sectionNumber),
  }) ?? [];
  const list = useRef<HTMLOListElement>(null);
  const [open, setOpen] = useState(() => new Set(openSections.get(moduleId)));
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [moving, setMoving] = useState(false);
  // The row a right-click landed on; none for the page around the rows.
  const [menuRow, setMenuRow] = useState<SidebarSection | null>(null);
  const editable = editor.isEditable;
  const canMove = editable && sections.length > 1;
  // The press that became a drag, so its click does not also open the row.
  const pressed = useRef(false);

  const fold = (key: string, unfold?: boolean) => setOpen(previous => {
    const next = new Set(previous);
    if (unfold ?? !next.has(key)) next.add(key);
    else next.delete(key);
    openSections.set(moduleId, next);
    return next;
  });
  const reveal = (key: string) => fold(key, true);

  // Each row sits under the listed rows above it with a lower level.
  const rows: { section: SidebarSection; parents: string[]; foldable: boolean }[] = [];
  const stack: SidebarSection[] = [];
  sections.forEach((section, index) => {
    while (stack.length && stack[stack.length - 1].level >= section.level) stack.pop();
    rows.push({ section, parents: stack.map(parent => parent.key), foldable: (sections[index + 1]?.level ?? 0) > section.level });
    stack.push(section);
  });
  const visible = rows.filter(row => row.parents.every(key => open.has(key)));

  const scrollToTop = () => {
    const container = editorHost.scrollContainer(editor.view.dom);
    if (container) container.scrollTop = 0;
  };

  const headingOf = (section: SidebarSection) => {
    const heading = resolveSidebarSection(editor.state, section.target);
    return heading ? outline(editor.state.doc).find(item => item.pos === heading.pos) ?? null : null;
  };

  const openSection = (section: SidebarSection) => {
    const heading = resolveSidebarSection(editor.state, section.target);
    if (!heading) return;
    const hidden = new Set(getFoldedRanges(editor.state)
      .filter(range => range.heading === heading.pos || (heading.pos >= range.from && heading.pos < range.to))
      .map(range => range.id));
    if (hidden.size) editor.commands.setFolds(getFoldedIds(editor.state).filter(id => !hidden.has(id)));
    editor.chain().setTextSelection(heading.pos + 1).showSection(heading.pos).focus().run();
    scrollToTop();
  };

  // A new heading at `pos`, opened on its own for typing its name.
  const insertSection = (pos: number, level: number) => {
    if (!editor.isEditable) {
      toast.error("This note is read-only. A section could not be added.");
      return;
    }
    editor.chain()
      .insertContentAt(pos, { type: "heading", attrs: { level, "data-toc-id": crypto.randomUUID() } })
      .setTextSelection(pos + 1).showSection(pos).focus().run();
    scrollToTop();
  };

  const addBelow = (section: SidebarSection) => {
    const heading = headingOf(section);
    if (heading) insertSection(heading.end, heading.level);
  };

  const remove = (section: SidebarSection) => {
    const heading = headingOf(section);
    if (!heading || !editor.isEditable) return;
    editor.chain().deleteRange({ from: heading.pos, to: heading.end }).run();
    toast(`Removed ${section.title}`, { action: { label: "Undo", onClick: () => { yUndo(editor.state); } } });
  };

  // Where a dragged section would land, as in Files: in the row under the
  // pointer from its middle, beside it from its top or bottom quarter. Below an
  // unfolded section is above its first child.
  const dropAt = (y: number, source: string): Drop | null => {
    const items = [...list.current?.querySelectorAll<HTMLElement>("[data-contents-row]") ?? []];
    if (items.length !== visible.length || !items.length) return null;
    const rects = items.map(item => item.getBoundingClientRect());
    const end = rects[rects.length - 1].bottom;
    let index = rects.findIndex(rect => y < rect.bottom);
    let edge: Drop["edge"] = "after";
    let over: string | undefined;
    // Past the list: after the last chapter.
    if (index === -1) index = visible.map(row => row.parents.length).lastIndexOf(0);
    else {
      const part = (y - rects[index].top) / rects[index].height;
      // A heading has no level below 6 to go in at.
      const margin = visible[index].section.level < 6 ? 0.25 : 0.5;
      edge = part < margin ? "before" : part >= 1 - margin ? "after" : "inside";
      over = visible[index].section.key;
    }
    const inSource = (row: typeof visible[number]) => row.section.key === source || row.parents.includes(source);
    if (inSource(visible[index])) return null;
    const child = visible[index + 1]?.parents.includes(visible[index].section.key);
    if (edge === "after" && child && y < end) { index += 1; edge = "before"; }
    const row = visible[index];
    const rect = rects[index];
    const indent = 16 * row.parents.length;
    // After the last chapter, the line goes below everything listed under it.
    const top = edge !== "after" ? rect.top : y < end ? rect.bottom : end;
    return { key: row.section.key, edge, level: row.section.level + (edge === "inside" ? 1 : 0), over,
      top, left: rect.left + indent, width: rect.width - indent };
  };

  // A folded section opens after the pointer rests on it.
  const hovered = drag?.moved && drop?.over && !open.has(drop.over) &&
    rows.some(row => row.foldable && row.section.key === drop.over) ? drop.over : null;
  useEffect(() => {
    if (!hovered) return;
    const timer = window.setTimeout(() => reveal(hovered), 2000);
    return () => window.clearTimeout(timer);
  }, [hovered]);
  // The rows under a still pointer are different once a section has opened.
  useLayoutEffect(() => {
    if (drag?.moved) setDrop(dropAt(drag.y, drag.key));
  }, [open]);

  // Moves a heading and everything under it, at the level of where it lands.
  const moveSection = (source: SidebarSection, target: SidebarSection, { edge, level }: Drop) => {
    const moved = headingOf(source);
    const anchor = headingOf(target);
    if (!moved || !anchor || !editor.isEditable) return;
    const at = edge === "before" ? anchor.pos : anchor.end;
    const shift = level - source.level;
    if (at > moved.pos && at < moved.end) return;
    if (!shift && (at === moved.pos || at === moved.end)) return;
    const blocks: Node[] = [];
    editor.state.doc.slice(moved.pos, moved.end).content.forEach(node => {
      blocks.push(node.type.name === "heading"
        ? node.type.create({ ...node.attrs, level: Math.min(6, Math.max(1, Number(node.attrs.level) + shift)) }, node.content, node.marks)
        : node);
    });
    const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
    // Its own Undo step, apart from typing just before or after.
    undo?.stopCapturing();
    const tr = editor.state.tr.delete(moved.pos, moved.end);
    const to = tr.mapping.map(at);
    tr.insert(to, blocks).setMeta("heading-outline-adjustment", true);
    editor.view.dispatch(tr);
    const root = editorFragment(editor.state);
    const chapters = level === 1 && root ? outline(editor.state.doc).filter(item => item.level === 1) : [];
    const index = chapters.findIndex(item => item.pos === to);
    const neighbour = chapters[index + 1] ?? chapters[index - 1];
    if (root && index !== -1 && neighbour) {
      placeChapter(root, headingId(editor.state.doc.nodeAt(chapters[index].pos)) ?? "",
        headingId(editor.state.doc.nodeAt(neighbour.pos)) ?? "", neighbour === chapters[index + 1] ? "before" : "after", undo);
    }
    undo?.stopCapturing();
    // The row stays in sight where it was put.
    if (edge === "inside") reveal(target.key);
  };

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, section: SidebarSection) => {
    pressed.current = false;
    if (!canMove || moving || event.button !== 0 || event.pointerType === "touch") return;
    pressed.current = true;
    const width = event.currentTarget.getBoundingClientRect().width;
    setDrag({ key: section.key, title: section.title, number: shownNumber(section, numbered),
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, width, moved: false });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent) => {
    if (!drag) return;
    const moved = drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > DRAG_THRESHOLD;
    setDrag({ ...drag, x: event.clientX, y: event.clientY, moved });
    if (moved) setDrop(dropAt(event.clientY, drag.key));
  };

  const endDrag = (event: ReactPointerEvent, section: SidebarSection) => {
    const current = drag;
    const target = drop;
    setDrag(null);
    setDrop(null);
    if (!current) return;
    if (!current.moved) {
      if (event.button === 0) openSection(section);
      return;
    }
    const anchor = sections.find(item => item.key === target?.key);
    if (!target || !anchor) return;
    if (section.level !== 1 || target.level !== 1) {
      moveSection(section, anchor, target);
      return;
    }
    setMoving(true);
    reorderSidebarSection({ moduleId, headingId: current.key, anchorId: target.key, edge: target.edge === "before" ? "before" : "after" }, { moduleId, editor, isReady: true })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "The section could not be moved."))
      .finally(() => setMoving(false));
  };

  const label = (section: SidebarSection) => <>
    {shownNumber(section, numbered) && <span className="shrink-0 text-xs tabular-nums">{shownNumber(section, numbered)}</span>}
    <span className="min-w-0 flex-1"><MiddleTruncate text={section.title} /></span>
  </>;

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<nav aria-label="Contents" className="mx-auto -mt-6 min-h-[60dvh] w-full max-w-3xl px-6 pb-10" />}
        onContextMenu={event => {
          const key = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-contents-row]")?.dataset.contentsRow : undefined;
          setMenuRow(sections.find(section => section.key === key) ?? null);
        }}>
        {sections.length ? (
          <ol ref={list}>
            {visible.map(({ section, parents, foldable }) => {
              const isOpen = open.has(section.key);
              return (
                <li key={section.key} data-contents-row={section.key} data-contents-chapter={section.level === 1 ? section.key : undefined}
                  className={cn("group/contents-row relative flex", drag?.moved && drag.key === section.key && "opacity-40",
                    drag?.moved && drop?.edge === "inside" && drop.key === section.key && "rounded-md bg-primary/15")}
                  style={{ paddingInlineStart: 16 * parents.length }}>
                  <div className={foldable ? foldRowClass : "flex min-w-0 flex-1"}>
                    {foldable && <button type="button" className={foldClass} aria-expanded={isOpen}
                      aria-label={`${isOpen ? "Hide" : "Show"} sections in ${section.title}`} onClick={() => fold(section.key)}>
                      {isOpen ? <ChevronDown /> : <ChevronRight />}
                    </button>}
                    <button type="button" data-contents-section={section.key}
                      className={cn(rowClass, foldable && "rounded-l-none pl-1", editable && "pr-9")}
                      title={[shownNumber(section, numbered), section.title].filter(Boolean).join(" ")}
                      onPointerDown={event => startDrag(event, section)}
                      onPointerMove={moveDrag}
                      onPointerUp={event => endDrag(event, section)}
                      onPointerCancel={() => { setDrag(null); setDrop(null); }}
                      onClick={event => { if (event.detail === 0 || !pressed.current) openSection(section); }}>
                      {label(section)}
                    </button>
                  </div>
                  {editable && <DropdownMenu>
                    <DropdownMenuTrigger render={<button type="button" className={actionClass} aria-label={`Actions for ${section.title}`} />}>
                      <Ellipsis />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuGroup>
                        <NumberingItem editor={editor} section={section} Item={DropdownMenuItem} />
                        <DropdownMenuItem onClick={() => addBelow(section)}><Plus />Add section below</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => remove(section)}><Trash2 />Remove section</DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>}
                </li>
              );
            })}
          </ol>
        ) : <p className="px-2 py-1.5 text-sm text-muted-foreground">No sections yet. Right-click to add one.</p>}
      </ContextMenuTrigger>
      {editable && <ContextMenuContent>
        <ContextMenuGroup>
          {menuRow ? <>
            <NumberingItem key={menuRow.key} editor={editor} section={menuRow} Item={ContextMenuItem} />
            <ContextMenuItem onClick={() => addBelow(menuRow)}><Plus />Add section below</ContextMenuItem>
            <ContextMenuItem variant="destructive" onClick={() => remove(menuRow)}><Trash2 />Remove section</ContextMenuItem>
          </> : <ContextMenuItem onClick={() => insertSection(editor.state.doc.content.size, 1)}><Plus />Add section</ContextMenuItem>}
        </ContextMenuGroup>
      </ContextMenuContent>}
      {drag?.moved && createPortal(<>
        {drop && drop.edge !== "inside" && <span aria-hidden className="pointer-events-none fixed z-[998] h-0.5 bg-primary"
          style={{ left: drop.left + 4, width: drop.width - 8, top: drop.top - 1 }} />}
        <div aria-hidden inert style={{ left: drag.x + 8, top: drag.y - 14, width: Math.min(drag.width, 320) }}
          className="floating-surface pointer-events-none fixed z-[999] flex min-h-8 cursor-grabbing items-center gap-2.5 rounded-md px-2 text-sm">
          {drag.number && <span className="shrink-0 text-xs tabular-nums">{drag.number}</span>}
          <MiddleTruncate text={drag.title} />
        </div>
      </>, document.body)}
    </ContextMenu>
  );
}
