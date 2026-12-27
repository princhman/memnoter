import { fromBase64, toBase64 } from "@/lib/base64";
import { pdfQuoteStore, type QuoteDraft } from "@/lib/pending-pdf-quote";

// The iPad Files preview and the note editor live in separate WebViews.
export async function exportPdfDraft(moduleId: string) {
  const draft = pdfQuoteStore(moduleId).state;
  if (!draft || draft.status !== "draft") throw new Error("The quote is no longer available.");
  if (draft.kind === "text") return JSON.stringify(draft);
  const { file, ...rest } = draft;
  return JSON.stringify({ ...rest, name: file.name, bytes: toBase64(new Uint8Array(await file.arrayBuffer())) });
}

export function importPdfDraft(moduleId: string, payload: string) {
  const draft = JSON.parse(payload) as QuoteDraft & { name: string; bytes: string };
  if (draft.moduleId !== moduleId || draft.status !== "draft") throw new Error("Wrong quote destination.");
  const store = pdfQuoteStore(moduleId);
  let incoming: QuoteDraft = draft;
  if (draft.kind === "image") {
    const { name, bytes, ...rest } = draft;
    const file = new File([new Uint8Array(fromBase64(bytes))], name, { type: "image/png" });
    incoming = { ...rest, file };
  }
  if (!store.state) { store.setState(() => incoming); return; }

  // Keep the incoming quote in the note session until its previous quote
  // is inserted or discarded. Multiple arrivals are offered in order.
  const subscription = store.subscribe(() => {
    if (!store.state) queueMicrotask(() => {
      if (store.state) return;
      subscription.unsubscribe();
      store.setState(() => incoming);
    });
  });
}
