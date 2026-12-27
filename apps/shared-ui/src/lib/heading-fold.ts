import { foldChevron } from "./fold-chevron.ts";
import { action } from "./shortcuts.ts";
import { outline, headingId } from "./outline.ts";
import { Extension } from "@tiptap/core";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { getFocusedSectionRange, sectionFocusKey } from "./section-focus.ts";

type HeadingFoldState = {
  // Folded headings by their table-of-contents id. Positions would not do: the
  // Yjs binding replaces the whole document when it renders, and ids are saved
  // with the note. Ids of deleted headings are kept so undo brings the fold back.
  folded: string[];
  outlineOpening?: boolean;
  // Two sets: when a block holding decorations is edited, ProseMirror rebuilds
  // its set from scratch, so the many hidden blocks stay apart from the toggles
  // inside headings, where typing happens.
  hidden: DecorationSet;
  toggles: DecorationSet;
  layout: string;
};

type Folds = Pick<HeadingFoldState, "folded" | "outlineOpening">;
type FoldAction = { type: "toggle"; id: string } | { type: "set"; ids: string[]; outlineOpening?: boolean };

export function outlineFoldIds(doc: PMNode) {
  return outline(doc).flatMap(({ id, ancestors }) => id !== null && !ancestors.length ? [id] : []);
}

export const headingFoldKey = new PluginKey<HeadingFoldState>("heading-fold");

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    headingFold: {
      toggleFold: (headingPos: number) => ReturnType;
      setFolds: (headingIds: string[]) => ReturnType;
      foldToOutline: () => ReturnType;
      // Fold the innermost open section around the caret, or the one above
      // it when that is folded already; unfold the innermost folded one.
      foldCurrentSection: () => ReturnType;
      unfoldCurrentSection: () => ReturnType;
    };
  }
}

function foldSections(doc: PMNode, { folded, outlineOpening }: Folds) {
  const foldedIds = new Set(folded);
  const headings = outline(doc);
  return headings.flatMap(({ id, pos, end, headingEnd: from }, index) => {
    if (id === null) return [];
    const isFolded = foldedIds.has(id);
    // The first disclosure also reveals any text above the first heading.
    const introEnd = outlineOpening && index === 0 ? pos : 0;
    return end > from || introEnd
      ? [{ heading: pos, id, from, to: end, introEnd: isFolded ? introEnd : 0, isFolded }]
      : [];
  });
}

function hiddenRanges(doc: PMNode, folds: Folds = { folded: [] }) {
  if (!folds.folded.length) return [];
  return foldSections(doc, folds).flatMap(({ heading, id, from, to, introEnd, isFolded }) => {
    if (!isFolded) return [];
    const ranges = [];
    if (introEnd) ranges.push({ heading, id, from: 0, to: introEnd });
    if (to > from) ranges.push({ heading, id, from, to });
    return ranges;
  });
}

export function getFoldedRanges(state: EditorState) {
  return hiddenRanges(state.doc, headingFoldKey.getState(state));
}

export function getFoldedIds(state: EditorState) {
  return [...new Set(getFoldedRanges(state).map(range => range.id))];
}

function createToggle(view: EditorView, getPos: () => number | undefined, folded: boolean) {
  const button = document.createElement("span");
  button.className = "heading-fold-toggle";
  button.contentEditable = "false";
  button.setAttribute("role", "button");
  button.setAttribute("aria-label", folded ? "Unfold section" : "Fold section");
  if (folded) button.dataset.folded = "";
  button.append(foldChevron());

  // Keep the caret where it is; folding is not an edit.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    const pos = getPos();
    const id = pos === undefined ? null : headingId(view.state.doc.nodeAt(pos - 1));
    if (id !== null) view.dispatch(foldTransaction(view.state, { type: "toggle", id }));
  });
  return button;
}

// One token per decorated top-level block, without positions: a toggle (folded
// or open, with its heading id) or a hidden block. Typing text leaves it as is,
// so the decorations can be mapped rather than rebuilt, which is costly in long
// notes: ProseMirror scans every decoration for each top-level block.
function foldLayout(doc: PMNode, folds: Folds, decorations?: { hidden: Decoration[]; toggles: Decoration[] }): string {
  const sections = foldSections(doc, folds);
  const tokens: string[] = [];
  let index = 0;
  let hiddenUntil = sections[0]?.introEnd ?? 0;

  doc.forEach((node, pos) => {
    if (pos < hiddenUntil) {
      tokens.push("x");
      decorations?.hidden.push(Decoration.node(pos, pos + node.nodeSize, { class: "section-hidden" }));
    }
    const section = sections[index];
    if (section?.heading !== pos) return;
    index++;
    const { isFolded, id, to } = section;
    if (isFolded) hiddenUntil = Math.max(hiddenUntil, to);
    tokens.push(`${isFolded ? "f" : "o"}${id}`);
    decorations?.toggles.push(
      Decoration.widget(
        pos + 1,
        (view, getPos) => createToggle(view, getPos, isFolded),
        {
          side: -1,
          ignoreSelection: true,
          stopEvent: () => true,
          key: isFolded ? "fold-folded" : "fold-open",
        },
      ),
    );
  });
  return tokens.join(" ");
}

function buildState(doc: PMNode, folds: Folds): HeadingFoldState {
  const decorations: { hidden: Decoration[]; toggles: Decoration[] } = { hidden: [], toggles: [] };
  const layout = foldLayout(doc, folds, decorations);
  return {
    ...folds,
    layout,
    hidden: DecorationSet.create(doc, decorations.hidden),
    toggles: DecorationSet.create(doc, decorations.toggles),
  };
}

// The foldable headings whose sections hold the caret, outermost first. A
// heading's own line counts as inside its section.
function sectionsAround(state: EditorState) {
  const { head } = state.selection;
  return outline(state.doc).flatMap(({ id, pos, end, headingEnd }) =>
    id !== null && pos < head && head <= end && end > headingEnd ? [{ pos, id }] : [],
  );
}

function applyAction({ folded, outlineOpening }: Folds, action: FoldAction): Folds {
  if (action.type === "set") return { folded: [...new Set(action.ids)], outlineOpening: action.outlineOpening ?? outlineOpening };
  const next = folded.includes(action.id)
    ? folded.filter(id => id !== action.id)
    : [...folded, action.id];
  return { folded: next, outlineOpening };
}

function foldTransaction(state: EditorState, action: FoldAction): Transaction {
  const tr = state.tr.setMeta(headingFoldKey, action);
  const next = applyAction(headingFoldKey.getState(state) ?? { folded: [] }, action);

  // A caret inside content that is about to be hidden moves up to its heading.
  const { head } = state.selection;
  const covering = hiddenRanges(state.doc, next).find(
    (range) => (range.from === 0 || head > range.from) && head < range.to,
  );
  if (covering) {
    const heading = state.doc.nodeAt(covering.heading)!;
    tr.setSelection(
      TextSelection.create(state.doc, covering.heading + heading.nodeSize - 1),
    );
    const focus = getFocusedSectionRange(state);
    if (focus && (tr.selection.head < focus.from || tr.selection.head >= focus.to)) {
      tr.setMeta(sectionFocusKey, { type: "clear" });
    }
  }
  return tr;
}

export const HeadingFold = Extension.create({
  name: "headingFold",

  addCommands() {
    return {
      toggleFold:
        (headingPos) =>
        ({ state, dispatch }) => {
          const id = headingId(state.doc.nodeAt(headingPos));
          if (id === null) return false;
          dispatch?.(foldTransaction(state, { type: "toggle", id }));
          return true;
        },
      setFolds:
        (headingIds) =>
        ({ state, dispatch }) => {
          dispatch?.(foldTransaction(state, { type: "set", ids: headingIds }));
          return true;
        },
      foldToOutline:
        () =>
        ({ state, dispatch }) => {
          const ids = outlineFoldIds(state.doc);
          if (!ids.length) return false;
          dispatch?.(foldTransaction(state, { type: "set", ids, outlineOpening: true }));
          return true;
        },
      foldCurrentSection:
        () =>
        ({ state, dispatch }) => {
          const folded = headingFoldKey.getState(state)?.folded ?? [];
          const target = sectionsAround(state)
            .reverse()
            .find((section) => !folded.includes(section.id));
          if (!target) return false;
          // A caret in the hidden content moves up onto the heading.
          dispatch?.(
            foldTransaction(state, { type: "toggle", id: target.id }).scrollIntoView(),
          );
          return true;
        },
      unfoldCurrentSection:
        () =>
        ({ state, dispatch }) => {
          const folded = headingFoldKey.getState(state)?.folded ?? [];
          const target = sectionsAround(state)
            .reverse()
            .find((section) => folded.includes(section.id));
          if (!target) return false;
          dispatch?.(foldTransaction(state, { type: "toggle", id: target.id }));
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      [action("section.fold").keys]: () => this.editor.commands.foldCurrentSection(),
      [action("section.unfold").keys]: () => this.editor.commands.unfoldCurrentSection(),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<HeadingFoldState>({
        key: headingFoldKey,
        state: {
          init: (_, state) => buildState(state.doc, { folded: [] }),
          apply(tr, value) {
            const action = tr.getMeta(headingFoldKey) as FoldAction | undefined;
            if (!action && !tr.docChanged) return value;

            const folds = action ? applyAction(value, action) : value;
            const layout = foldLayout(tr.doc, folds);
            if (layout === value.layout) {
              // The Yjs binding replaces the whole document when it renders,
              // which drops mapped decorations; rebuild if any went missing.
              const hidden = value.hidden.map(tr.mapping, tr.doc);
              const toggles = value.toggles.map(tr.mapping, tr.doc);
              const expected = layout ? layout.split(" ").length : 0;
              if (hidden.find().length + toggles.find().length === expected) {
                return { folded: folds.folded, outlineOpening: folds.outlineOpening, hidden, toggles, layout };
              }
            }
            return buildState(tr.doc, folds);
          },
        },
        props: {
          decorations: (state) => headingFoldKey.getState(state)?.hidden,
        },
        // Unfold any section the caret moves into, e.g. with the arrow keys
        // or a search match, so it never sits in hidden content. Yjs renders
        // move the caret as a side effect, which is not the user moving it.
        appendTransaction(transactions, oldState, newState) {
          if (
            !transactions.some(
              (tr) =>
                (tr.selectionSet || tr.docChanged) &&
                !tr.getMeta(ySyncPluginKey)?.isChangeOrigin,
            ) ||
            oldState.selection.eq(newState.selection)
          ) {
            return null;
          }
          const { folded } = headingFoldKey.getState(newState)!;
          const { head } = newState.selection;
          const revealed = getFoldedRanges(newState)
            .filter((range) => (range.from === 0 || head > range.from) && head < range.to)
            .map((range) => range.id);
          if (!revealed.length) return null;

          return newState.tr.setMeta(headingFoldKey, {
            type: "set",
            ids: folded.filter((id) => !revealed.includes(id)),
          } satisfies FoldAction);
        },
      }),
      new Plugin({
        props: {
          decorations: (state) => headingFoldKey.getState(state)?.toggles,
        },
      }),
    ];
  },
});
