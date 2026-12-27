import { useEffect, useMemo, useState } from "react";
import { CardBrowserView, type CardBrowserActions } from "../components/cards/card-browser";
import { setCardRowHeight } from "../components/cards/card-browser-state";
import { prepareCardBrowser } from "../components/cards/use-browse-cards";
import { postNativeEvent } from "../lib/backend";
import { flushCardSyncs } from "../lib/card-sync";
import "./cards-touch.css";

// Rows a finger can hit, as in iPad lists. Only this host loads this module.
setCardRowHeight(44);

/** The card browser inside the iPad review web view, over the Review home. */
// Native shows the back button in its bar.
export function ReviewCards({ moduleId, study }: {
  moduleId?: string;
  study: (cardStudy: string, moduleId?: string) => void;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void flushCardSyncs().then(() => prepareCardBrowser(moduleId, moduleId)).finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [moduleId]);
  const actions = useMemo<CardBrowserActions>(() => ({
    openNote: (moduleId, cardId) => postNativeEvent("editCard", { moduleId, cardId }),
    study,
    goToNotes: moduleId => postNativeEvent("openModule", { moduleId }),
  }), [study]);
  return <main className="review-cards review-touch">
    {ready ? <CardBrowserView moduleId={moduleId} scope={moduleId} showAll={() => {}} actions={actions} />
      : <p role="status" className="pt-10 text-center text-muted-foreground">Loading cards…</p>}
  </main>;
}
