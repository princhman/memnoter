import type { ReactNode, Ref } from "react";
import { Plus } from "lucide-react";
import { IconTooltip } from "@/components/icon-tooltip";

export type TablePlacement = { left: number; right: number; top: number; bottom: number };

// Both editors supply viewport geometry; this chrome never enters document content.
export function TableControlsView({ ref, placement, caret, append, children, toolbarPosition, edgeButtonOffset = 0 }: {
  ref?: Ref<HTMLDivElement>;
  placement: TablePlacement;
  caret: boolean;
  append: (column: boolean) => void;
  children: ReactNode;
  edgeButtonOffset?: number;
  toolbarPosition?: { left: number; top: number; maxWidth: number } | null;
}) {
  const { left, right, top, bottom } = placement;
  return <div ref={ref} data-table-controls onMouseDown={event => event.preventDefault()}>
    <IconTooltip label="Add column">
      <button type="button" className="table-edge table-edge-column bg-muted text-muted-foreground hover:bg-control-accent/15 hover:text-link focus-visible:bg-control-accent/15 focus-visible:text-link focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring" aria-label="Add column" style={{ left: right + edgeButtonOffset, top, height: bottom - top }} onClick={() => append(true)}><Plus size={14} /></button>
    </IconTooltip>
    <IconTooltip label="Add row" hint="Tab in last cell">
      <button type="button" className="table-edge table-edge-row bg-muted text-muted-foreground hover:bg-control-accent/15 hover:text-link focus-visible:bg-control-accent/15 focus-visible:text-link focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring" aria-label="Add row" style={{ left, top: bottom + edgeButtonOffset, width: right - left }} onClick={() => append(false)}><Plus size={14} /></button>
    </IconTooltip>
    {caret && toolbarPosition !== null && <div role="toolbar" aria-label="Table actions" className="table-caret-toolbar floating-surface bg-popover text-popover-foreground shadow-md" style={toolbarPosition ?? { left: Math.max(8, Math.min(left, window.innerWidth - 320)), top: top >= 44 ? top - 42 : bottom + 20 }}>
      {children}
    </div>}
  </div>;
}
