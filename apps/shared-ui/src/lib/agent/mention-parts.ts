// A message is typed text with mentions in it.
import type { JSONContent } from "@tiptap/core";
import { mentionTarget } from "../mention.ts";

export type MentionRef = { target: NonNullable<ReturnType<typeof mentionTarget>>; label: string };
export type Part = string | MentionRef;

export const partsText = (parts: Part[]) => parts.map(part => typeof part === "string" ? part : `@${part.label}`).join("");

/** The message box's document as parts, paragraphs becoming lines. */
export function docParts(doc: JSONContent, label: (target: MentionRef["target"]) => string): Part[] {
  const parts: Part[] = [];
  const add = (part: Part) => {
    if (typeof part === "string" && typeof parts[parts.length - 1] === "string") parts[parts.length - 1] += part;
    else if (part) parts.push(part);
  };
  doc.content?.forEach((block, index) => {
    if (index) add("\n");
    for (const node of block.content ?? []) {
      const target = node.type === "mention" ? mentionTarget(node.attrs?.target) : null;
      if (target) add({ target, label: label(target) });
      else add(node.type === "hardBreak" ? "\n" : node.text ?? "");
    }
  });
  // Space around the message is not part of it.
  if (typeof parts[0] === "string") parts[0] = parts[0].trimStart();
  if (typeof parts[parts.length - 1] === "string") parts[parts.length - 1] = (parts[parts.length - 1] as string).trimEnd();
  return parts.filter(part => part !== "");
}
