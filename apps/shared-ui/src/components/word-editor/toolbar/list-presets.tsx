import type { Command } from "@tiptap/pm/state";
import type { ListLevel, NumberFormat } from "@stll/folio-core/types/document";
import { withCanonicalCommand } from "@stll/folio-core/prosemirror/canonicalCommands";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Menu } from "./shared";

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
export function ListPresets({ kind, disabled, run }: { kind: "bullet" | "numbered"; disabled: boolean; run: (command: Command) => void }) {
  return <Menu label={kind === "bullet" ? "Bullet styles" : "Number styles"} icon={<></>} disabled={disabled}>
    <div className="word-list-presets">
      {(kind === "bullet" ? bullets : numbers).map(preset => <DropdownMenuItem key={preset.label} aria-label={preset.label} onClick={() => run(applyListPreset(preset))}>
        <span aria-hidden="true">{preset.formats[0] === "bullet" ? preset.markers.map((marker, index) => <span key={index}>{marker} <i /></span>) : preset.label.split(" ").map((marker, index) => <span key={index}>{marker} <i /></span>)}</span>
      </DropdownMenuItem>)}
    </div>
  </Menu>;
}
