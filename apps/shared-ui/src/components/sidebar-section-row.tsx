import { useDraggable, useDroppable, useDndMonitor } from "@dnd-kit/core";
import { useState } from "react";
import { createPortal } from "react-dom";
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

export function SidebarSectionLabel({ title, number }: { title: string; number?: string }) {
  return <>
    {number && <span className="shrink-0 tabular-nums text-muted-foreground">{number}</span>}
    <MiddleTruncate text={title} />
  </>;
}

export function SidebarSectionRow({ moduleId, headingId, title, number, selected, canReorder, onClick }: {
  moduleId: string; headingId: string; title: string; number?: string; selected: boolean; canReorder: boolean; onClick: () => void;
}) {
  const id = `section:${moduleId}:${headingId}`;
  const data: SectionDrag = { kind: "section", moduleId, headingId, title, number };
  const drag = useDraggable({ id, disabled: !canReorder, data });
  const drop = useDroppable({ id, disabled: !canReorder, data });
  const [pointerY, setPointerY] = useState(0);
  useDndMonitor({
    onDragMove: ({ over, activatorEvent, delta }) => {
      if (over?.id === id && activatorEvent instanceof PointerEvent) setPointerY(activatorEvent.clientY + delta.y);
    },
    onDragOver: ({ over, activatorEvent, delta }) => {
      if (over?.id === id && activatorEvent instanceof PointerEvent) setPointerY(activatorEvent.clientY + delta.y);
    },
  });
  const rect = drop.node.current?.getBoundingClientRect();
  const after = rect && pointerY >= rect.top + rect.height / 2;
  return <SidebarMenuItem ref={node => { drag.setNodeRef(node); drop.setNodeRef(node); }}
    data-sidebar-section={headingId}
    className={`relative ${drag.isDragging ? "opacity-40" : ""}`}>
    {drop.isOver && rect && createPortal(
      <span aria-hidden="true" data-sidebar-section-drop className="pointer-events-none fixed z-[1000] h-0.5 bg-primary"
        style={{ left: rect.left + 4, width: rect.width - 8, top: (after ? rect.bottom : rect.top) - 1 }} />,
      document.body,
    )}
    <SidebarMenuButton isActive={selected} aria-current={selected ? "location" : undefined}
      title={number ? `${number} ${title}` : title}
      className={canReorder ? "cursor-grab active:cursor-grabbing" : undefined}
      onPointerDown={event => { if (event.pointerType !== "touch") drag.listeners?.onPointerDown?.(event); }} onClick={onClick}>
      <SidebarSectionLabel title={title} number={number} />
    </SidebarMenuButton>
  </SidebarMenuItem>;
}
