import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { useShapeDrawing } from "./drawing";
import { CommandSubmenu } from "./command-menu";
import { SHAPE_GALLERY, shapePreview } from "@pptx-editor.dev/core/editor";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "../ui/dropdown-menu";
import { IconTooltip } from "../icon-tooltip";
const categoryNames: Record<string, string> = { basic: "Shapes", arrows: "Arrows", callouts: "Callouts", equation: "Equation symbols", flowchart: "Flowchart", stars: "Stars and banners" };
function shapeName(preset: string) {
  const names: Record<string, string> = { rect: "Rectangle", roundRect: "Rounded rectangle", rtTriangle: "Right triangle", can: "Cylinder", mathPlus: "Plus", mathMinus: "Minus" };
  return names[preset] ?? preset.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
}
export function ShapeMenuItems() {
  const draw = useShapeDrawing();
  return <>{SHAPE_GALLERY.filter(group => group.id !== "lines").map(group => <DropdownMenuSub key={group.id}><DropdownMenuSubTrigger>{categoryNames[group.id] ?? group.id}</DropdownMenuSubTrigger><DropdownMenuSubContent><div className="grid w-64 grid-cols-6 gap-1 p-1">{group.presets.map(preset => {
    const preview = shapePreview(preset); if (!preview) return null;
    return <IconTooltip key={preset} label={shapeName(preset)}><DropdownMenuItem aria-label={shapeName(preset)} className="flex size-9 items-center justify-center rounded hover:bg-accent hover:text-accent-foreground" onClick={() => { draw({ type: "insertShape", preset }); }}><svg viewBox={preview.viewBox} className="size-6" aria-hidden="true">{preview.paths.map((path, i) => <path key={i} d={path.d} fill={path.fill ? "currentColor" : "none"} fillOpacity={0.15} stroke={path.stroke ? "currentColor" : "none"} strokeWidth={4} />)}</svg></DropdownMenuItem></IconTooltip>;
  })}</div></DropdownMenuSubContent></DropdownMenuSub>)}<DropdownMenuSub><DropdownMenuSubTrigger>Lines and connectors</DropdownMenuSubTrigger><DropdownMenuSubContent>{([["Line", "line"], ["Arrow", "arrow"], ["Elbow connector", "elbow"], ["Curved connector", "curved"]] as const).map(([label, kind]) => <DropdownMenuItem key={kind} onClick={() => draw({ type: "insertLine", kind })}>{label}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub></>;
}
export function LineStyleItems({ editor }: { editor: PptxEditorInstance }) {
  return <><CommandSubmenu editor={editor} label="Dash" actions={([["Solid", "solid"], ["Dashed", "dash"], ["Dotted", "sysDot"], ["Dash-dot", "dashDot"], ["Long dash", "lgDash"]] as const).map(([label, dash]) => [label, { type: "setLineDash", dash }])} />{(["head", "tail"] as const).map(end => <CommandSubmenu key={end} editor={editor} label={end === "head" ? "Start arrow" : "End arrow"} actions={(["none", "triangle", "arrow", "stealth", "oval", "diamond"] as const).map(value => [value === "none" ? "None" : value[0].toUpperCase() + value.slice(1), { type: "setLineEnds", [end]: value }])} />)}</>;
}
