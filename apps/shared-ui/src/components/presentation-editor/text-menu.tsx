import { useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { Baseline } from "lucide-react";
import { DropdownMenuSeparator } from "../ui/dropdown-menu";
import { Button } from "../ui/button";
import { IconTooltip } from "../icon-tooltip";
import { ColourPicker } from "../document-pickers";
import { CommandItems, CommandSubmenu } from "./command-menu";

const themeNames: Record<string, string> = { bg1: "Background 1", tx1: "Text 1", bg2: "Background 2", tx2: "Text 2", accent1: "Accent 1", accent2: "Accent 2", accent3: "Accent 3", accent4: "Accent 4", accent5: "Accent 5", accent6: "Accent 6" };
type TextMenuProps = { editor: PptxEditorInstance };

export function PresentationTextColour({ editor, disabled, colour }: TextMenuProps & { disabled: boolean; colour?: string }) {
  const [highlight, setHighlight] = useState(false);
  return <ColourPicker className="presentation-text-colour" label="Text colour" icon={<Baseline className="size-4" />} disabled={disabled} colour={colour} highlight={highlight} none={highlight ? "No highlight" : "Automatic"}
    onOpenChange={open => { if (!open) setHighlight(false); }}
    onChange={color => { editor.exec(highlight ? { type: "setHighlight", color } : { type: "setTextColor", color }); editor.focus(); }}
    beforePalette={close => highlight ? <Button variant="ghost" size="sm" className="mb-2 w-full justify-start px-0" onClick={() => setHighlight(false)}>Text colour</Button> : <>
      <p className="mb-2 text-xs text-muted-foreground">Theme colours</p>
      <div className="mb-2 grid grid-cols-10 gap-1">{editor.snapshot().themeColors.flat().map(swatch => {
        const label = `${themeNames[swatch.slot] ?? swatch.slot}${swatch.shift ? `, ${swatch.shift > 0 ? "lighter" : "darker"} ${Math.abs(swatch.shift)}%` : ""}`;
        return <IconTooltip key={`${swatch.slot}-${swatch.shift}`} label={label}><button type="button" aria-label={label} className="size-5 rounded-sm shadow-sm outline-none hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary" style={{ background: swatch.color }} onClick={() => { editor.exec({ type: "setTextColor", color: { theme: swatch.slot, shift: swatch.shift } }); close(); editor.focus(); }} /></IconTooltip>;
      })}</div>
    </>}
    afterPalette={() => !highlight && <Button variant="ghost" size="sm" className="mt-2 w-full justify-start px-0" onClick={() => setHighlight(true)}>Highlight</Button>}
  />;
}

export function TextAlignItems({ editor }: TextMenuProps) {
  return <><CommandItems editor={editor} actions={[["Left", { type: "setAlign", align: "l" }], ["Centre", { type: "setAlign", align: "ctr" }], ["Right", { type: "setAlign", align: "r" }], ["Justify", { type: "setAlign", align: "just" }]]} />
    <DropdownMenuSeparator />
    <CommandItems editor={editor} actions={[["Top", { type: "setVerticalAlign", anchor: "t" }], ["Middle", { type: "setVerticalAlign", anchor: "ctr" }], ["Bottom", { type: "setVerticalAlign", anchor: "b" }]]} />
  </>;
}

export function TextSpacingItems({ editor }: TextMenuProps) {
  return <><CommandItems editor={editor} actions={[1, 1.15, 1.5, 2].map(multiple => [`${multiple} line spacing`, { type: "setLineSpacing", multiple }])} />
    <DropdownMenuSeparator />
    <CommandSubmenu editor={editor} label="Before paragraph" actions={[["0 pt", { type: "setParagraphFormat", spaceBeforePt: 0 }], ["6 pt", { type: "setParagraphFormat", spaceBeforePt: 6 }], ["12 pt", { type: "setParagraphFormat", spaceBeforePt: 12 }]]} />
    <CommandSubmenu editor={editor} label="After paragraph" actions={[["0 pt", { type: "setParagraphFormat", spaceAfterPt: 0 }], ["6 pt", { type: "setParagraphFormat", spaceAfterPt: 6 }], ["12 pt", { type: "setParagraphFormat", spaceAfterPt: 12 }]]} />
  </>;
}

export function TextListItems({ editor, numbered }: TextMenuProps & { numbered?: boolean }) {
  return <><CommandItems editor={editor} actions={numbered ? [["1. 2. 3.", { type: "setBulletFormat", format: { kind: "number", scheme: "arabicPeriod" } }], ["a. b. c.", { type: "setBulletFormat", format: { kind: "number", scheme: "alphaLcPeriod" } }], ["I. II. III.", { type: "setBulletFormat", format: { kind: "number", scheme: "romanUcPeriod" } }]] : [["Filled bullets", { type: "setBulletFormat", format: { kind: "bullet", char: "\u2022" } }], ["Hollow bullets", { type: "setBulletFormat", format: { kind: "bullet", char: "\u25e6" } }], ["Square bullets", { type: "setBulletFormat", format: { kind: "bullet", char: "\u25aa" } }]]} />
    <DropdownMenuSeparator />
    <CommandItems editor={editor} actions={[["Increase list level", { type: "indent", direction: 1 }], ["Decrease list level", { type: "indent", direction: -1 }]]} />
  </>;
}

export function MoreTextItems({ editor }: TextMenuProps) {
  return <><CommandItems editor={editor} actions={[["Strikethrough", { type: "toggleStrike" }], ["Superscript", { type: "toggleSuperscript" }], ["Subscript", { type: "toggleSubscript" }]]} />
    <DropdownMenuSeparator />
    <CommandSubmenu editor={editor} label="Change case" actions={([["Sentence case", "sentence"], ["lowercase", "lower"], ["UPPERCASE", "upper"], ["Title Case", "capitalize"], ["Toggle case", "toggle"]] as const).map(([label, value]) => [label, { type: "changeCase", case: value }])} />
    <CommandSubmenu editor={editor} label="Text fitting" actions={[["Grow text box", { type: "setAutofit", mode: "shape" }], ["Shrink text on overflow", { type: "setAutofit", mode: "shrink" }], ["Keep text box size", { type: "setAutofit", mode: "none" }]]} />
    <DropdownMenuSeparator />
    <CommandItems editor={editor} actions={[["Format painter", { type: "toggleFormatPainter" }], ["Clear formatting", { type: "clearFormatting" }]]} />
  </>;
}
