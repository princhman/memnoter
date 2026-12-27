import { MenuIcon } from "./command-menu";
import { CircleOff, Ellipsis, Grid2X2, GripHorizontal, Minus, PaintBucket, PanelBottom, PanelLeft, PanelRight, PanelTop, Square, SquareDashed, Table2, type LucideIcon } from "lucide-react";
import { DEFAULT_TABLE_BORDER_PEN } from "@pptx-editor.dev/core/editor";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot, TableBorderSpec, TableBorderTarget } from "@pptx-editor.dev/core/contracts";
import { ColourPicker } from "../document-pickers";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../ui/dropdown-menu";
import { usePresentationValue } from "./state";
const borderValue = (snapshot: EditorSnapshot) => snapshot.tableBorderPen ?? DEFAULT_TABLE_BORDER_PEN;
const edges = [["All borders", Grid2X2, "all"], ["Outside borders", Square, "outside"], ["Inside borders", SquareDashed, "inside"], ["Top", PanelTop, "top"], ["Bottom", PanelBottom, "bottom"], ["Left", PanelLeft, "left"], ["Right", PanelRight, "right"], ["No borders", CircleOff, "none"]] satisfies [string, LucideIcon, TableBorderTarget][];
export function PresentationTableBorders({ editor }: { editor: PptxEditorInstance }) {
  const pen = usePresentationValue(editor, borderValue);
  const apply = (scope: TableBorderTarget, spec: TableBorderSpec = editor.snapshot().tableBorderPen?.spec ?? DEFAULT_TABLE_BORDER_PEN.spec) => {
    const command = scope === "none" ? { type: "setTableBorders", scope } as const : { type: "setTableBorders", scope, spec } as const;
    if (editor.exec(command).ok) editor.exec({ type: "setTableBorderPen", pen: { target: scope === "none" ? pen.target : scope, drawn: scope !== "none", spec } });
    editor.focus();
  };
  return <DropdownMenuSub><DropdownMenuSubTrigger><MenuIcon icon={Table2} />Cell borders</DropdownMenuSubTrigger><DropdownMenuSubContent>
    <ColourPicker submenu label="Colour" icon={<MenuIcon icon={PaintBucket} />} disabled={false} none="No borders" onChange={color => color ? apply(pen.target, { ...pen.spec, color }) : apply("none")} />
    <DropdownMenuSub><DropdownMenuSubTrigger><MenuIcon icon={Minus} />Weight</DropdownMenuSubTrigger><DropdownMenuSubContent>{[0.5, 1, 2, 3, 4, 6].map(width => <DropdownMenuItem key={width} className={pen.spec.width === width ? "bg-accent text-accent-foreground" : undefined} onClick={() => apply(pen.target, { ...pen.spec, width })}><MenuIcon icon={Minus} />{width} pt</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
    <DropdownMenuSub><DropdownMenuSubTrigger><MenuIcon icon={GripHorizontal} />Dash</DropdownMenuSubTrigger><DropdownMenuSubContent>{([["Solid", Minus, "solid"], ["Dashed", GripHorizontal, "dash"], ["Dotted", Ellipsis, "sysDot"], ["Dash-dot", GripHorizontal, "dashDot"]] as const).map(([label, icon, dash]) => <DropdownMenuItem key={dash} className={(pen.spec.dash ?? "solid") === dash ? "bg-accent text-accent-foreground" : undefined} onClick={() => apply(pen.target, { ...pen.spec, dash })}><MenuIcon icon={icon} />{label}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
    <DropdownMenuSeparator />
    {edges.map(([label, icon, scope]) => <DropdownMenuItem key={scope} onClick={() => apply(scope)}><MenuIcon icon={icon} />{label}</DropdownMenuItem>)}
  </DropdownMenuSubContent></DropdownMenuSub>;
}
