import { toast } from "sonner";
import { CARD_FLAGS } from "./card-flags";
import { CARD_UNDO_SUPERSEDED, setCardState, undoCardState, type CardStateEdit } from "./card-state";

const report = (error: unknown) => { toast.error(error instanceof Error ? error.message : String(error)); };

// Suspending and flagging from a note's card dot. The note's own undo covers
// its text, not card state, so the toast offers to take the change back.
export async function editFromCardDot(cardIds: string[], edits: CardStateEdit[]) {
  try {
    const token = await setCardState(cardIds, edits);
    if (!token.length) return;
    const [edit] = edits;
    const message = edit.field === "suspended" ? edit.value ? "Card suspended" : "Card unsuspended"
      : edit.field === "flag" && edit.value ? `Flagged ${CARD_FLAGS[edit.value].name.toLowerCase()}` : "Flag removed";
    toast(message, { id: "card-dot-action", duration: 5000,
      action: { label: "Undo", onClick: () => void undoCardState(token).then(inverse => {
        if (inverse === null) toast(CARD_UNDO_SUPERSEDED);
      }).catch(report) } });
  } catch (error) { report(error); }
}
