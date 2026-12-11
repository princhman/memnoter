import { writableCopy } from "@stll/folio-core/types/documentModel";
import type { Command } from "@tiptap/pm/state";
import type { ParagraphFormatting } from "@stll/folio-core/types/formatting";
import { expectParagraphAttrs } from "@stll/folio-core/prosemirror/attrs";
import { withCanonicalParagraphFormatting } from "@stll/folio-core/prosemirror/canonicalCommands";

const bottom: NonNullable<ParagraphFormatting["borders"]>["bottom"] = {
  style: "single",
  size: 6,
  space: 1,
  color: { rgb: "000000" },
};

export const insertHorizontalLine: Command = withCanonicalParagraphFormatting(
  (state, dispatch) => {
    const { $from } = state.selection;
    if ($from.parent.type.name !== "paragraph") return false;
    if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(), undefined, {
      ...$from.parent.attrs,
      borders: { ...expectParagraphAttrs($from.parent).borders, bottom },
    }));
    return true;
  },
  paragraph => ({ borders: { ...writableCopy<ParagraphFormatting["borders"]>(expectParagraphAttrs(paragraph).borders), bottom } }),
);
