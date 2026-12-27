import { ZoomIn, ZoomOut } from "lucide-react";
import { ToolButton } from "./ui/tool-button";

export function DocumentZoom({ percent, canDecrease, canIncrease, decrease, increase, outHint, inHint, inMenu }: {
  percent: number;
  canDecrease: boolean;
  canIncrease: boolean;
  decrease: () => void;
  increase: () => void;
  outHint?: string;
  inHint?: string;
  inMenu?: boolean;
}) {
  const controls = <>
    <ToolButton label="Zoom out" hint={outHint} disabled={!canDecrease} onClick={decrease}><ZoomOut /></ToolButton>
    <span className="min-w-8 shrink-0 text-center text-[11px] tabular-nums text-muted-foreground" aria-label="Zoom level">{percent}%</span>
    <ToolButton label="Zoom in" hint={inHint} disabled={!canIncrease} onClick={increase}><ZoomIn /></ToolButton>
  </>;
  return inMenu ? <div className="flex items-center gap-1 px-1.5 py-1">
    <span className="mr-auto text-sm">Zoom</span>
    {controls}
  </div> : controls;
}
