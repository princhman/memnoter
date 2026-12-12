import { createDocumentSaveReceiver } from "./document-save-receiver";
import { EditorState } from "@tiptap/pm/state";
import { DOCUMENT_OP_SCHEMA_VERSION, createCanonicalSessionTaking, publishCanonicalProjection } from "@stll/folio-core/canonical/canonicalSession";
import { CANONICAL_DOCX_PARSE_OPTIONS, openOwnedCanonicalDocx } from "@stll/folio-core/docx/canonicalSessionInput";
import { parseDocx } from "@stll/folio-core/docx/parser";
import { serializeCanonicalSave } from "@stll/folio-core/docx/canonicalSave";
import type { WordSaveRequest, WordSaveResponse } from "./word-save-protocol";

export function createWordSaveReceiver(send: (message: WordSaveResponse, transfer?: Transferable[]) => void) {
  return createDocumentSaveReceiver({
    async open(bytes: ArrayBuffer, password?: string) {
      const parsed = await openOwnedCanonicalDocx(bytes, { ...CANONICAL_DOCX_PARSE_OPTIONS, password });
      if (parsed.isErr()) throw parsed.error;
      const document = parsed.value.document;
      const opened = createCanonicalSessionTaking(document, document.package.styles);
      if (opened.isErr()) throw opened.error;
      const session = opened.value;
      return { session, state: EditorState.create({ doc: session.projection.doc }) };
    },
    version: mirror => mirror.session.version,
    commit(mirror, batch: Extract<WordSaveRequest, { type: "commit" }>["batch"]) {
      const { session, state } = mirror;
      if (batch.version !== session.version + 1) throw new Error("The background document missed an edit.");
      const prepared = session.prepareRemote(state, { type: "rebased", batch: {
        schema: DOCUMENT_OP_SCHEMA_VERSION, actor: "autosave", baseRev: session.version, revision: batch.version,
        opId: batch.opId, ops: batch.ops,
      } });
      if (prepared.isErr()) throw prepared.error;
      const published = publishCanonicalProjection({ state, session, commit: prepared.value });
      if (published.isErr()) throw published.error;
      mirror.state = published.value.state;
    },
    async save({ session }) {
      const snapshot = session.captureSaveSnapshot();
      const saved = await serializeCanonicalSave({ snapshot });
      // Rebase here too: parsing a newly saved package must never run on the UI thread.
      if (saved.path === "selective" && session.beginSaveBaseline(snapshot.version)) {
        const reopened = await parseDocx(saved.buffer.slice(0), { preloadFonts: false });
        session.completeSaveBaseline(snapshot.version, reopened);
      }
      return saved.buffer;
    },
  }, send);
}
