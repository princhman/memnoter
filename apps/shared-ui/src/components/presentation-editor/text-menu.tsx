import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { Baseline } from "lucide-react";
import { ColourPicker } from "../document-pickers";
import { CommandItems, CommandSubmenu } from "./command-menu";
export function TextMenuItems({ editor }: { editor: PptxEditorInstance }) {
  return <><CommandSubmenu editor={editor} label="Vertical alignment" actions={[["Top", { type: "setVerticalAlign", anchor: "t" }], ["Middle", { type: "setVerticalAlign", anchor: "ctr" }], ["Bottom", { type: "setVerticalAlign", anchor: "b" }]]} />
    <CommandSubmenu editor={editor} label="Text fitting" actions={[["Grow text box", { type: "setAutofit", mode: "shape" }], ["Shrink text on overflow", { type: "setAutofit", mode: "shrink" }], ["Keep text box size", { type: "setAutofit", mode: "none" }]]} />
    <CommandSubmenu editor={editor} label="Text style" actions={[["Strikethrough", { type: "toggleStrike" }], ["Superscript", { type: "toggleSuperscript" }], ["Subscript", { type: "toggleSubscript" }]]} />
    <ColourPicker submenu label="Highlight" icon={<Baseline className="size-4" />} disabled={false} none="No highlight" onChange={color => { editor.exec({ type: "setHighlight", color }); editor.focus(); }} />
    <CommandSubmenu editor={editor} label="Change case" actions={([["Sentence case", "sentence"], ["lowercase", "lower"], ["UPPERCASE", "upper"], ["Title Case", "capitalize"], ["Toggle case", "toggle"]] as const).map(([label, value]) => [label, { type: "changeCase", case: value }])} />
    <CommandSubmenu editor={editor} label="List level" actions={[["Increase indent", { type: "indent", direction: 1 }], ["Decrease indent", { type: "indent", direction: -1 }]]} />
    <CommandSubmenu editor={editor} label="Paragraph spacing" actions={[["No space before", { type: "setParagraphFormat", spaceBeforePt: 0 }], ["6 pt before", { type: "setParagraphFormat", spaceBeforePt: 6 }], ["12 pt before", { type: "setParagraphFormat", spaceBeforePt: 12 }], ["No space after", { type: "setParagraphFormat", spaceAfterPt: 0 }], ["6 pt after", { type: "setParagraphFormat", spaceAfterPt: 6 }], ["12 pt after", { type: "setParagraphFormat", spaceAfterPt: 12 }]]} />
    <CommandItems editor={editor} actions={[["Format painter", { type: "toggleFormatPainter" }], ["Clear formatting", { type: "clearFormatting" }]]} />
  </>;
}
