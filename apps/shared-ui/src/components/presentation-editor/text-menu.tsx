import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent, DropdownMenuItem } from "../ui/dropdown-menu";
import { IconTooltip } from "../icon-tooltip";
import { Baseline } from "lucide-react";
import { ColourPicker } from "../document-pickers";
import { CommandItems, CommandSubmenu } from "./command-menu";
const themeNames: Record<string, string> = { bg1: "Background 1", tx1: "Text 1", bg2: "Background 2", tx2: "Text 2", accent1: "Accent 1", accent2: "Accent 2", accent3: "Accent 3", accent4: "Accent 4", accent5: "Accent 5", accent6: "Accent 6" };
export function TextMenuItems({ editor }: { editor: PptxEditorInstance }) {
  return <><DropdownMenuSub><DropdownMenuSubTrigger>Theme text colours</DropdownMenuSubTrigger><DropdownMenuSubContent><div className="grid grid-cols-10 gap-1 p-1">{editor.snapshot().themeColors.flat().map(swatch => <IconTooltip key={`${swatch.slot}-${swatch.shift}`} label={`${themeNames[swatch.slot] ?? swatch.slot}${swatch.shift ? `, ${swatch.shift > 0 ? "lighter" : "darker"} ${Math.abs(swatch.shift)}%` : ""}`}><DropdownMenuItem aria-label={`${themeNames[swatch.slot] ?? swatch.slot} ${swatch.shift}%`} className="size-5 rounded-sm p-0" style={{ background: swatch.color }} onClick={() => { editor.exec({ type: "setTextColor", color: { theme: swatch.slot, shift: swatch.shift } }); editor.focus(); }} /></IconTooltip>)}</div></DropdownMenuSubContent></DropdownMenuSub><CommandSubmenu editor={editor} label="Vertical alignment" actions={[["Top", { type: "setVerticalAlign", anchor: "t" }], ["Middle", { type: "setVerticalAlign", anchor: "ctr" }], ["Bottom", { type: "setVerticalAlign", anchor: "b" }]]} />
    <CommandSubmenu editor={editor} label="Text fitting" actions={[["Grow text box", { type: "setAutofit", mode: "shape" }], ["Shrink text on overflow", { type: "setAutofit", mode: "shrink" }], ["Keep text box size", { type: "setAutofit", mode: "none" }]]} />
    <CommandSubmenu editor={editor} label="Text style" actions={[["Strikethrough", { type: "toggleStrike" }], ["Superscript", { type: "toggleSuperscript" }], ["Subscript", { type: "toggleSubscript" }]]} />
    <ColourPicker submenu label="Highlight" icon={<Baseline className="size-4" />} disabled={false} none="No highlight" onChange={color => { editor.exec({ type: "setHighlight", color }); editor.focus(); }} />
    <CommandSubmenu editor={editor} label="Change case" actions={([["Sentence case", "sentence"], ["lowercase", "lower"], ["UPPERCASE", "upper"], ["Title Case", "capitalize"], ["Toggle case", "toggle"]] as const).map(([label, value]) => [label, { type: "changeCase", case: value }])} />
    <CommandSubmenu editor={editor} label="List level" actions={[["Increase indent", { type: "indent", direction: 1 }], ["Decrease indent", { type: "indent", direction: -1 }]]} />
    <CommandSubmenu editor={editor} label="Paragraph spacing" actions={[["No space before", { type: "setParagraphFormat", spaceBeforePt: 0 }], ["6 pt before", { type: "setParagraphFormat", spaceBeforePt: 6 }], ["12 pt before", { type: "setParagraphFormat", spaceBeforePt: 12 }], ["No space after", { type: "setParagraphFormat", spaceAfterPt: 0 }], ["6 pt after", { type: "setParagraphFormat", spaceAfterPt: 6 }], ["12 pt after", { type: "setParagraphFormat", spaceAfterPt: 12 }]]} />
    <CommandItems editor={editor} actions={[["Format painter", { type: "toggleFormatPainter" }], ["Clear formatting", { type: "clearFormatting" }]]} />
  </>;
}
