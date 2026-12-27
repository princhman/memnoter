import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { SidebarSectionLabel } from "./sidebar-section-row";
import { editorFragment, liveSidebarSections, resolveSidebarSection, type SidebarSection } from "@/lib/sidebar-section-data";
import { getFoldedIds, getFoldedRanges } from "@/lib/heading-fold";
import { reorderSidebarSection } from "@/lib/section-reorder";
import { editorHost } from "@/lib/editor-host";

type Drop = { key: string; edge: "before" | "after"; top: number; left: number; width: number };
type Drag = { key: string; title: string; number?: string; startX: number; startY: number; x: number; y: number; width: number; moved: boolean };

const DRAG_THRESHOLD = 4;

/** A note's whole-note view as a table of contents: open a section to read and edit it on its own. */
export function NoteContentsPage({ editor, moduleId, numbered }: { editor: Editor; moduleId: string; numbered?: boolean }) {
  const sections = useEditorState({
    editor,
    selector: ({ editor }) => editor ? liveSidebarSections(editor.state.doc, editorFragment(editor.state), "all") : [],
    equalityFn: (a, b) => !!b && a.length === b.length && a.every((item, index) =>
      item.key === b[index].key && item.title === b[index].title && item.level === b[index].level && item.number === b[index].number),
  }) ?? [];
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [moving, setMoving] = useState(false);
  const canMove = editor.isEditable && sections.filter(section => section.level === 1).length > 1;

  const scrollToTop = () => {
    const container = editorHost.scrollContainer(editor.view.dom);
    if (container) container.scrollTop = 0;
  };

  const open = (section: SidebarSection) => {
    const heading = resolveSidebarSection(editor.state, section.target);
    if (!heading) return;
    const hidden = new Set(getFoldedRanges(editor.state)
      .filter(range => range.heading === heading.pos || (heading.pos >= range.from && heading.pos < range.to))
      .map(range => range.id));
    if (hidden.size) editor.commands.setFolds(getFoldedIds(editor.state).filter(id => !hidden.has(id)));
    editor.chain().setTextSelection(heading.pos + 1).showSection(heading.pos).focus().run();
    scrollToTop();
  };

  const add = () => {
    if (!editor.isEditable) {
      toast.error("This note is read-only. A section could not be added.");
      return;
    }
    const end = editor.state.doc.content.size;
    editor.chain()
      .insertContentAt(end, { type: "heading", attrs: { level: 1, "data-toc-id": crypto.randomUUID() } })
      .setTextSelection(end + 1).showSection(end).focus().run();
    scrollToTop();
  };

  // Where a dragged chapter would land: before or after the nearest other chapter.
  const dropAt = (y: number, source: string): Drop | null => {
    const rows = [...list.current?.querySelectorAll<HTMLElement>("[data-contents-chapter]") ?? []];
    let best: Drop | null = null;
    let distance = Infinity;
    for (const row of rows) {
      const key = row.dataset.contentsChapter!;
      if (key === source) continue;
      const rect = row.getBoundingClientRect();
      // A chapter's subsections follow it in the list; "after" goes below the last of them.
      let bottom = rect.bottom;
      for (let next = row.nextElementSibling; next instanceof HTMLElement && !next.dataset.contentsChapter; next = next.nextElementSibling) {
        bottom = next.getBoundingClientRect().bottom;
      }
      for (const [edge, top] of [["before", rect.top], ["after", bottom]] as const) {
        const gap = Math.abs(y - top);
        if (gap < distance) { distance = gap; best = { key, edge, top, left: rect.left, width: rect.width }; }
      }
    }
    return best;
  };

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, section: SidebarSection) => {
    if (!canMove || moving || section.level !== 1 || event.button !== 0 || event.pointerType === "touch") return;
    const width = event.currentTarget.getBoundingClientRect().width;
    setDrag({ key: section.key, title: section.title, number: numbered ? section.number : undefined,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, width, moved: false });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent) => {
    if (!drag) return;
    const moved = drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > DRAG_THRESHOLD;
    setDrag({ ...drag, x: event.clientX, y: event.clientY, moved });
    if (moved) setDrop(dropAt(event.clientY, drag.key));
  };

  const endDrag = (section: SidebarSection) => {
    const current = drag;
    const target = drop;
    setDrag(null);
    setDrop(null);
    if (!current?.moved) {
      open(section);
      return;
    }
    if (!target) return;
    setMoving(true);
    reorderSidebarSection({ moduleId, headingId: current.key, anchorId: target.key, edge: target.edge }, { moduleId, editor, isReady: true })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "The section could not be moved."))
      .finally(() => setMoving(false));
  };

  return (
    <nav aria-label="Contents" className="mx-auto w-full max-w-3xl px-6 py-10">
      {sections.length ? (
        <ol ref={list} className="flex flex-col">
          {sections.map(section => (
            <li key={section.key} data-contents-chapter={section.level === 1 ? section.key : undefined}
              className={drag?.moved && drag.key === section.key ? "opacity-40" : undefined}>
              <button type="button" data-contents-section={section.key}
                className={`flex w-full min-w-0 items-baseline gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none ${
                  section.level === 1 ? "text-base font-medium" : "text-sm text-muted-foreground"}`}
                style={{ paddingInlineStart: 8 + (section.level - 1) * 20 }}
                title={numbered && section.number ? `${section.number} ${section.title}` : section.title}
                onPointerDown={event => startDrag(event, section)}
                onPointerMove={moveDrag}
                onPointerUp={() => endDrag(section)}
                onPointerCancel={() => { setDrag(null); setDrop(null); }}
                onClick={event => { if (event.detail === 0) open(section); }}>
                <SidebarSectionLabel title={section.title} number={numbered ? section.number : undefined} />
              </button>
            </li>
          ))}
        </ol>
      ) : <p className="px-2 py-1.5 text-sm text-muted-foreground">No sections yet.</p>}
      {editor.isEditable && (
        <Button variant="ghost" size="sm" className="mt-2 text-muted-foreground" onClick={add}>
          <Plus aria-hidden />Add section
        </Button>
      )}
      {drag?.moved && createPortal(<>
        {drop && <span aria-hidden className="pointer-events-none fixed z-[998] h-0.5 bg-primary"
          style={{ left: drop.left + 4, width: drop.width - 8, top: drop.top - 1 }} />}
        <div aria-hidden inert style={{ left: drag.x + 8, top: drag.y - 14, width: Math.min(drag.width, 320) }}
          className="floating-surface pointer-events-none fixed z-[999] flex cursor-grabbing items-baseline gap-2 rounded-md px-2 py-1.5 text-base font-medium">
          <SidebarSectionLabel title={drag.title} number={drag.number} />
        </div>
      </>, document.body)}
    </nav>
  );
}
