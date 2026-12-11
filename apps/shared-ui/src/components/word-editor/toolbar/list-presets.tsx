import { wordKeys } from "../shortcuts";
import { IndentDecrease, IndentIncrease, List, ListChecks, ListEnd, ListOrdered, RotateCcw } from "lucide-react";
import type { Command } from "@tiptap/pm/state";
import type { ListLevel, NumberFormat } from "@stll/folio-core/types/document";
import { withCanonicalCommand } from "@stll/folio-core/prosemirror/canonicalCommands";
import * as commands from "@stll/folio-core/prosemirror";
import type { EditorState } from "@tiptap/pm/state";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menu, MenuItem, SubMenu } from "./shared";

type ListPreset = { label: string; formats: NumberFormat[]; markers: string[]; outline?: boolean };
const bullets: ListPreset[] = [
  { label: "Bullets \u2022 ○ ■", formats: ["bullet"], markers: ["\u2022", "○", "■"] },
  { label: "Dash bullets", formats: ["bullet"], markers: ["–"] },
  { label: "Arrow bullets", formats: ["bullet"], markers: ["➔"] },
];
const numbers: ListPreset[] = [
  { label: "1. a. i.", formats: ["decimal", "lowerLetter", "lowerRoman"], markers: ["%1."] },
  { label: "1) a) i)", formats: ["decimal", "lowerLetter", "lowerRoman"], markers: ["%1)"] },
  { label: "A. 1. a.", formats: ["upperLetter", "decimal", "lowerLetter"], markers: ["%1."] },
  { label: "I. A. 1.", formats: ["upperRoman", "upperLetter", "decimal"], markers: ["%1."] },
  { label: "1. 1.1 1.1.1", formats: ["decimal"], markers: ["%1"], outline: true },
];
export const checklist = () => applyListPreset({ label: "Checklist", formats: ["bullet"], markers: ["☐"] });
export function applyListPreset(preset: ListPreset): Command {
  const levels: ListLevel[] = Array.from({ length: 9 }, (_, ilvl) => ({
    ilvl, start: 1,
    numFmt: preset.formats[ilvl % preset.formats.length],
    lvlText: preset.outline
      ? Array.from({ length: ilvl + 1 }, (_, index) => `%${index + 1}`).join(".")
      : preset.markers[ilvl % preset.markers.length].split("%1").join(`%${ilvl + 1}`),
    suffix: "tab",
    pPr: { indentLeft: (ilvl + 1) * 720, indentFirstLine: 360, hangingIndent: true },
  }));
  return withCanonicalCommand(() => false, () => [{ type: "setListPreset", levels }]);
}
export function ListPresets({ disabled, run, state }: { disabled: boolean; run: (command: Command) => void; state?: EditorState }) {
  return <Menu label="List options" chevronOnly disabled={disabled}>
    <SubMenu label="Bullet styles" icon={List}>
      {bullets.map(preset => <MenuItem icon={List} key={preset.label} label={preset.label} action={() => run(applyListPreset(preset))} />)}
    </SubMenu>
    <SubMenu label="Number styles" icon={ListOrdered}>
      {numbers.map(preset => <MenuItem icon={ListOrdered} key={preset.label} label={preset.label} action={() => run(applyListPreset(preset))} />)}
    </SubMenu>
    <MenuItem label="Checklist" hint={wordKeys.checklist} icon={ListChecks} action={() => run(checklist())} />
    <DropdownMenuSeparator />
    <MenuItem label="Restart numbering" icon={RotateCcw} disabled={!state || commands.listNumberingMenuState(state).type === "none"} action={() => run(commands.restartNumbering)} />
    <MenuItem label="Continue numbering" icon={ListEnd} disabled={!state || !commands.continueNumbering(state)} action={() => run(commands.continueNumbering)} />
    <MenuItem label="Increase list level" icon={IndentIncrease} action={() => run(commands.increaseListLevel)} />
    <MenuItem label="Decrease list level" icon={IndentDecrease} action={() => run(commands.decreaseListLevel)} />
  </Menu>;
}
