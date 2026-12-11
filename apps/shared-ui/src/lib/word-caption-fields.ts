import { parseFieldInstruction } from "@stll/folio-core/docx/fieldParser";
import type { FolioDerivedFields } from "@stll/folio-core/types/fields";

export type CaptionLabel = "Figure" | "Table";

function captionSequence(instruction: string) {
  const field = parseFieldInstruction(instruction);
  const label = field.argument?.toLowerCase();
  if (field.type !== "SEQ" || (label !== "figure" && label !== "table")) return null;
  // Word can cache other formats or use heading-level numbering. Leave those
  // results to Word instead of replacing them with a decimal caption number.
  if (field.switches.some(entry => {
    const name = entry.switch.toLowerCase();
    return name !== "r" && name !== "c" &&
      !(name === "*" && /^(arabic|mergeformat)$/i.test(entry.value ?? ""));
  })) return null;
  return { label, switches: field.switches };
}

export const wordCaptionFields: FolioDerivedFields = {
  owns: instruction => captionSequence(instruction) !== null,
  displayTexts: instructions => {
    const counters = new Map<string, number>();
    return instructions.map(instruction => {
      const sequence = captionSequence(instruction);
      if (!sequence) return "";
      const { label, switches } = sequence;
      const reset = switches.find(entry => entry.switch.toLowerCase() === "r")?.value;
      const repeat = switches.some(entry => entry.switch.toLowerCase() === "c");
      const previous = counters.get(label) ?? 0;
      const value = reset !== undefined ? Number.parseInt(reset, 10) || 1 : repeat ? previous : previous + 1;
      counters.set(label, value);
      return String(value);
    });
  },
};
