import { DEFAULT_TABLE_BORDER_PEN } from "@pptx-editor.dev/core/editor";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot, TableBorderSpec, TableBorderTarget } from "@pptx-editor.dev/core/contracts";
import { PaintBucket } from "lucide-react";
import { ColourPicker } from "../document-pickers";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../ui/dropdown-menu";
import { usePresentationValue } from "./state";
const borderValue = (snapshot: EditorSnapshot) => snapshot.tableBorderPen ?? DEFAULT_TABLE_BORDER_PEN;
const edges = [["All borders", "all"], ["Outside borders", "outside"], ["Inside borders", "inside"], ["Top", "top"], ["Bottom", "bottom"], ["Left", "left"], ["Right", "right"], ["No borders", "none"]] satisfies [string, TableBorderTarget][];
export function PresentationTableBorders({ editor }: { editor: PptxEditorInstance }) {
  const pen = usePresentationValue(editor, borderValue);
  const apply = (scope: TableBorderTarget, spec: TableBorderSpec = editor.snapshot().tableBorderPen?.spec ?? DEFAULT_TABLE_BORDER_PEN.spec) => {
    const command = scope === "none" ? { type: "setTableBorders", scope } as const : { type: "setTableBorders", scope, spec } as const;
    if (editor.exec(command).ok) editor.exec({ type: "setTableBorderPen", pen: { target: scope === "none" ? pen.target : scope, drawn: scope !== "none", spec } });
    editor.focus();
  };
  return <DropdownMenuSub><DropdownMenuSubTrigger>Cell borders</DropdownMenuSubTrigger><DropdownMenuSubContent>
    <ColourPicker submenu label="Colour" icon={<PaintBucket className="size-4" />} disabled={false} none="No borders" onChange={color => color ? apply(pen.target, { ...pen.spec, color }) : apply("none")} />
    <DropdownMenuSub><DropdownMenuSubTrigger>Weight</DropdownMenuSubTrigger><DropdownMenuSubContent>{[0.5, 1, 2, 3, 4, 6].map(width => <DropdownMenuItem key={width} onClick={() => apply(pen.target, { ...pen.spec, width })}>{width} pt</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
    <DropdownMenuSub><DropdownMenuSubTrigger>Dash</DropdownMenuSubTrigger><DropdownMenuSubContent>{([["Solid", "solid"], ["Dashed", "dash"], ["Dotted", "sysDot"], ["Dash-dot", "dashDot"]] as const).map(([label, dash]) => <DropdownMenuItem key={dash} onClick={() => apply(pen.target, { ...pen.spec, dash })}>{label}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
    {edges.map(([label, scope]) => <DropdownMenuItem key={scope} onClick={() => apply(scope)}>{label}</DropdownMenuItem>)}
  </DropdownMenuSubContent></DropdownMenuSub>;
}
