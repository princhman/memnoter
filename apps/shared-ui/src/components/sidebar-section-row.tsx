import { useDraggable, useDroppable, useDndContext, type Collision, type UniqueIdentifier } from "@dnd-kit/core";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";
import { SidebarMenuItem, SidebarMenuButton } from "./ui/sidebar";
import { MiddleTruncate } from "./middle-truncate";

type SectionDrag = { kind: "section"; moduleId: string; headingId: string; title: string; number?: string };

export function isSectionDrag(data: unknown): data is SectionDrag {
  return typeof data === "object" && data !== null &&
    "kind" in data && data.kind === "section" &&
    "moduleId" in data && typeof data.moduleId === "string" &&
    "headingId" in data && typeof data.headingId === "string" && !!data.headingId &&
    "title" in data && typeof data.title === "string" &&
    (!("number" in data) || data.number === undefined || typeof data.number === "string");
}

export function sectionDropEdge(collisions: Collision[] | null, id: UniqueIdentifier) {
  const collision = collisions?.[0];
  const edge: unknown = collision?.data?.sectionEdge;
  if (collision?.id === id && (edge === "before" || edge === "after")) return edge;
}

export function SidebarSectionLabel({ title, number }: { title: string; number?: string }) {
  return <>
    {number && <span className="shrink-0 tabular-nums">{number}</span>}
    <MiddleTruncate text={title} />
  </>;
}

export function SidebarSectionRow({ moduleId, headingId, title, number, level, selected, canReorder, onClick, folded, onToggleFold }: {
  moduleId: string; headingId: string; title: string; number?: string; level: number; selected: boolean; canReorder: boolean; onClick: () => void;
  /** Set when the row has deeper rows under it: whether they are hidden. */
  folded?: boolean; onToggleFold?: () => void;
}) {
  const id = `section:${moduleId}:${headingId}`;
  const indent = (level - 1) * 20;
  const data: SectionDrag = { kind: "section", moduleId, headingId, title, number };
  const drag = useDraggable({ id, disabled: !canReorder, data });
  const drop = useDroppable({ id, disabled: !canReorder, data });
  const { collisions } = useDndContext();
  const edge = sectionDropEdge(collisions, id);
  const row = drop.isOver && edge ? drop.node.current : null;
  const rect = row?.getBoundingClientRect();
  let bottom = rect?.bottom;
  if (edge === "after" && row) {
    for (let next = row.nextElementSibling; next && Number(next.getAttribute("data-heading-level")) > level; next = next.nextElementSibling) {
      bottom = next.getBoundingClientRect().bottom;
    }
  }
  return <SidebarMenuItem ref={node => { drag.setNodeRef(node); drop.setNodeRef(node); }}
    data-sidebar-section={headingId} data-heading-level={level}
    className={`relative ${drag.isDragging ? "opacity-40" : ""}`}>
    {/* Under the dragged copy, which dnd-kit draws at z-index 999. */}
    {rect && createPortal(
      <span aria-hidden="true" data-sidebar-section-drop className="pointer-events-none fixed z-[998] h-0.5 bg-primary"
        style={{ left: rect.left + 4, width: rect.width - 8, top: (edge === "after" ? bottom ?? rect.bottom : rect.top) - 1 }} />,
      document.body,
    )}
    {/* Nested like module rows: each level starts under its parent's title. */}
    <div style={{ marginInlineStart: indent }}
      className={folded === undefined ? undefined : "group/section-row relative flex rounded-md hover:bg-sidebar-accent/50 has-data-active:bg-sidebar-accent"}>
      {/* The same split row as a module: the chevron is its own half. Only a row with one makes room for it. */}
      {folded !== undefined && <button type="button" aria-label={`${folded ? "Expand" : "Collapse"} ${title}`} aria-expanded={!folded}
        className="flex h-8 w-6 shrink-0 items-center justify-center rounded-l-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground group-has-data-active/section-row:hover:bg-sidebar-foreground/10 focus-visible:outline-2 focus-visible:outline-ring"
        onPointerDown={event => event.stopPropagation()} onClick={onToggleFold}>
        <ChevronRight aria-hidden className={`size-3.5 ${folded ? "" : "rotate-90"}`} />
      </button>}
      <SidebarMenuButton isActive={selected} aria-current={selected ? "location" : undefined}
        className={folded === undefined ? undefined : "min-w-0 flex-1 rounded-l-none pl-1"}
        title={number ? `${number} ${title}` : title}
        onPointerDown={event => { if (event.pointerType !== "touch") drag.listeners?.onPointerDown?.(event); }} onClick={onClick}>
        <SidebarSectionLabel title={title} number={number} />
      </SidebarMenuButton>
    </div>
  </SidebarMenuItem>;
}
