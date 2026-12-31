import { outline } from "./outline.ts";
import { separateCardHistory } from "./group-card-commands.ts";
import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Mapping } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

// The one source of heading numbers. `wholeNote` is the module's "Chapter
// numbering"; without it, only headings inside a numbered section get a number.
export function headingNumbers(doc: Node, wholeNote: boolean) {
  return numberHeadings(outline(doc), wholeNote);
}

type Count = { level: number; number: number }[];

// Missing heading levels do not invent empty chapters: H1 → H3 is 1 → 1.1.
export function numberHeadings(headings: readonly { pos: number; level: number; numbersSection?: boolean }[], wholeNote: boolean) {
  const result = new Map<number, string>();
  const count = (stack: Count, pos: number, level: number) => {
    let previous = 0;
    while (stack.length && stack[stack.length - 1].level > level) previous = stack.pop()!.number;
    if (stack[stack.length - 1]?.level === level) stack[stack.length - 1].number++;
    else stack.push({ level, number: previous + 1 });
    result.set(pos, stack.map(entry => entry.number).join("."));
  };
  const note: Count = [];
  // The numbered sections around the current heading, innermost last. Each has
  // its own count; the heading that opens one belongs to the section outside it.
  const sections: { level: number; stack: Count }[] = [];
  for (const { pos, level, numbersSection } of headings) {
    if (wholeNote) {
      count(note, pos, level);
      continue;
    }
    while (sections.length && sections[sections.length - 1].level >= level) sections.pop();
    const section = sections[sections.length - 1];
    if (section) count(section.stack, pos, level);
    if (numbersSection) sections.push({ level, stack: [] });
  }
  return result;
}

// Lists built away from the module keep both numbers and pick one when shown.
export function shownNumber(item: { number?: string; sectionNumber?: string }, wholeNote?: boolean) {
  return (wholeNote ? item.number : item.sectionNumber) || undefined;
}

// The heading menu's switch for the heading at `pos`. There is none while the
// whole note is numbered, or for a heading that can have nothing under it.
export function sectionNumberingSwitch(state: EditorState, pos: number) {
  const node = state.doc.nodeAt(pos);
  if (headingNumberingKey.getState(state) || node?.type.name !== "heading") return null;
  const on = node.attrs.numberSection === true;
  if (!on && (Number(node.attrs.level) >= 6 || !outline(state.doc).some(heading => heading.pos === pos))) return null;
  return {
    title: on ? "Stop numbering this section" : "Number headings in this section",
    run: (view: EditorView) => {
      const tr = state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, numberSection: on ? null : true });
      separateCardHistory(view.state, tr);
      view.dispatch(tr);
    },
  };
}

// Written only while switched on: builds without it open the note read-only.
export const NumberedSections = Extension.create({
  name: "numberedSections",
  addGlobalAttributes() {
    return [{
      types: ["heading"],
      attributes: {
        numberSection: {
          default: null,
          parseHTML: element => element.getAttribute("data-number-section") === "true" || null,
          renderHTML: attributes => attributes.numberSection ? { "data-number-section": "true" } : {},
        },
      },
    }];
  },
  addProseMirrorPlugins() {
    // Splitting a heading copies its attributes to both halves. The second one
    // holds what follows, so only it stays numbered.
    return [new Plugin({
      appendTransaction(transactions, oldState, newState) {
        if (!transactions.some(tr => tr.docChanged) ||
          transactions.some(tr => isHistoryTransaction(tr) || tr.getMeta(ySyncPluginKey))) return null;
        const mapping = new Mapping();
        for (const tr of transactions) mapping.appendMapping(tr.mapping);
        const fix = newState.tr;
        for (const heading of outline(oldState.doc)) {
          if (!heading.numbersSection) continue;
          const old = oldState.doc.nodeAt(heading.pos)!;
          const pos = mapping.map(heading.pos, -1);
          const first = newState.doc.nodeAt(pos);
          const second = first && newState.doc.nodeAt(pos + first.nodeSize);
          // A split carries the old title's end into the second heading, and
          // each half keeps its side of the title, less any selection replaced.
          if (first?.attrs.numberSection && second?.attrs.numberSection &&
            mapping.map(heading.pos + old.nodeSize - 1, -1) === pos + first.nodeSize + second.nodeSize - 1 &&
            first.content.size + second.content.size <= old.content.size &&
            old.textContent.startsWith(first.textContent) && old.textContent.endsWith(second.textContent)) {
            fix.setNodeMarkup(pos, undefined, { ...first.attrs, numberSection: null });
          }
        }
        return fix.docChanged ? fix : null;
      },
    })];
  },
});

export const headingNumberingKey = new PluginKey<boolean>("headingNumbering");
export const HeadingNumbering = Extension.create({
  name: "headingNumbering",
  addProseMirrorPlugins() {
    // Selection-only transactions keep the immutable document and its numbers.
    const caches = [new WeakMap<Node, DecorationSet>(), new WeakMap<Node, DecorationSet>()];
    return [new Plugin({
      key: headingNumberingKey,
      state: {
        init: () => false,
        apply: (tr, enabled) => tr.getMeta(headingNumberingKey) ?? enabled,
      },
      props: {
        decorations(state) {
          const wholeNote = !!headingNumberingKey.getState(state);
          const cache = caches[Number(wholeNote)];
          const cached = cache.get(state.doc);
          if (cached) return cached;
          const decorations = DecorationSet.create(state.doc, [...headingNumbers(state.doc, wholeNote)].map(([pos, number]) =>
            Decoration.widget(pos + 1, (view) => {
              const span = view.dom.ownerDocument.createElement("span");
              span.className = "heading-number";
              span.contentEditable = "false";
              span.setAttribute("aria-hidden", "true");
              span.textContent = `${number}\u00a0`;
              return span;
            }, {
              // Keep the caret and newly typed text after the number, including
              // in an empty heading with only ProseMirror's trailing break.
              side: -1,
              ignoreSelection: true,
              key: `heading-number-${number}`,
            }),
          ));
          cache.set(state.doc, decorations);
          return decorations;
        },
      },
    })];
  },
});
