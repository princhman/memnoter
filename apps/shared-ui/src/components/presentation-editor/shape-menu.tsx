import { ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Calculator, Circle, CircleOff, CornerDownRight, Diamond, Ellipsis, GripHorizontal, MessageSquare, Minus, Shapes, Star, Triangle, Workflow, type LucideIcon } from "lucide-react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { useShapeDrawing } from "./drawing";
import { CommandSubmenu, MenuIcon } from "./command-menu";
import { SHAPE_GALLERY, shapePreview } from "@pptx-editor.dev/core/editor";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "../ui/dropdown-menu";
import { IconTooltip } from "../icon-tooltip";
const categories: Record<string, readonly [label: string, icon: LucideIcon]> = {
  basic: ["Shapes", Shapes],
  arrows: ["Arrows", ArrowRight],
  callouts: ["Callouts", MessageSquare],
  equation: ["Equation symbols", Calculator],
  flowchart: ["Flowchart", Workflow],
  stars: ["Stars and banners", Star],
};
function shapeName(preset: string) {
  const names: Record<string, string> = { rect: "Rectangle", roundRect: "Rounded rectangle", rtTriangle: "Right triangle", can: "Cylinder", mathPlus: "Plus", mathMinus: "Minus" };
  return names[preset] ?? preset.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
}
const connectorItems = [
  ["Line", Minus, "line"],
  ["Arrow", ArrowUpRight, "arrow"],
  ["Elbow connector", CornerDownRight, "elbow"],
  ["Curved connector", ArrowDownRight, "curved"],
] as const;

export function ShapeMenuItems() {
  const draw = useShapeDrawing();
  return <>
    {SHAPE_GALLERY.filter(group => group.id !== "lines").map(group => {
      const [label, icon] = categories[group.id] ?? [group.id, Shapes];
      return <DropdownMenuSub key={group.id}>
        <DropdownMenuSubTrigger><MenuIcon icon={icon} />{label}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <div className="grid w-64 max-w-full grid-cols-[repeat(auto-fit,minmax(min(2.25rem,100%),1fr))] gap-1 p-1">{group.presets.map(preset => {
            const preview = shapePreview(preset);
            if (!preview) return null;
            const name = shapeName(preset);
            return <IconTooltip key={preset} label={name}>
              <DropdownMenuItem aria-label={name} className="flex size-9 items-center justify-center rounded hover:bg-accent hover:text-accent-foreground" onClick={() => draw({ type: "insertShape", preset })}>
                <svg viewBox={preview.viewBox} className="size-6" aria-hidden="true">{preview.paths.map((path, i) => <path key={i} d={path.d} fill={path.fill ? "currentColor" : "none"} fillOpacity={0.15} stroke={path.stroke ? "currentColor" : "none"} strokeWidth={4} />)}</svg>
              </DropdownMenuItem>
            </IconTooltip>;
          })}</div>
        </DropdownMenuSubContent>
      </DropdownMenuSub>;
    })}
    <DropdownMenuSeparator />
    <DropdownMenuSub>
      <DropdownMenuSubTrigger><MenuIcon icon={Workflow} />Lines and connectors</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {connectorItems.map(([label, icon, kind]) => <DropdownMenuItem key={kind} onClick={() => draw({ type: "insertLine", kind })}><MenuIcon icon={icon} />{label}</DropdownMenuItem>)}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  </>;
}

const lineEnds = [
  ["None", CircleOff, "none"],
  ["Triangle", Triangle, "triangle"],
  ["Arrow", ArrowRight, "arrow"],
  ["Stealth", ArrowUpRight, "stealth"],
  ["Oval", Circle, "oval"],
  ["Diamond", Diamond, "diamond"],
] as const;

export function LineStyleItems({ editor }: { editor: PptxEditorInstance }) {
  return <><CommandSubmenu editor={editor} label="Dash" icon={GripHorizontal} actions={([["Solid", Minus, "solid"], ["Dashed", GripHorizontal, "dash"], ["Dotted", Ellipsis, "sysDot"], ["Dash-dot", GripHorizontal, "dashDot"], ["Long dash", GripHorizontal, "lgDash"]] as const).map(([label, icon, dash]) => [label, icon, { type: "setLineDash", dash }])} />{(["head", "tail"] as const).map(end => <CommandSubmenu key={end} editor={editor} label={end === "head" ? "Start arrow" : "End arrow"} icon={end === "head" ? ArrowLeft : ArrowRight} actions={lineEnds.map(([label, icon, value]) => [label, icon, { type: "setLineEnds", [end]: value }])} />)}</>;
}
