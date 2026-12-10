import { EditorState } from "@tiptap/pm/state";
import { DOCUMENT_OP_SCHEMA_VERSION, createCanonicalSessionTaking, publishCanonicalProjection, type CanonicalSession } from "@stll/folio-core/canonical/canonicalSession";
import { CANONICAL_DOCX_PARSE_OPTIONS, openOwnedCanonicalDocx } from "@stll/folio-core/docx/canonicalSessionInput";
import { parseDocx } from "@stll/folio-core/docx/parser";
import { serializeCanonicalSave } from "@stll/folio-core/docx/canonicalSave";
import type { WordSaveRequest, WordSaveResponse } from "./word-save-protocol";

const source: Uint8Array[] = [];
let session: CanonicalSession | undefined;
let state: EditorState;
let queue = Promise.resolve();
function send(message: WordSaveResponse, transfer: Transferable[] = []) { self.postMessage(message, { transfer }); }
async function receive(message: WordSaveRequest) {
  switch (message.type) {
    case "source": source.push(message.bytes); return;
    case "open": {
      const bytes = new Uint8Array(source.reduce((size, chunk) => size + chunk.byteLength, 0));
      let offset = 0;
      for (const chunk of source) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      source.length = 0;
      const parsed = await openOwnedCanonicalDocx(bytes.buffer, { ...CANONICAL_DOCX_PARSE_OPTIONS, password: message.password });
      if (parsed.isErr()) throw parsed.error;
      const document = parsed.value.document;
      const opened = createCanonicalSessionTaking(document, document.package.styles);
      if (opened.isErr()) throw opened.error;
      session = opened.value;
      state = EditorState.create({ doc: session.projection.doc });
      return;
    }
    case "commit": {
      if (!session || message.batch.version !== session.version + 1) throw new Error("The background document missed an edit.");
      const prepared = session.prepareRemote(state, { type: "rebased", batch: {
        schema: DOCUMENT_OP_SCHEMA_VERSION, actor: "autosave", baseRev: session.version, revision: message.batch.version,
        opId: message.batch.opId, ops: message.batch.ops,
      } });
      if (prepared.isErr()) throw prepared.error;
      const published = publishCanonicalProjection({ state, session, commit: prepared.value });
      if (published.isErr()) throw published.error;
      state = published.value.state;
      return;
    }
    case "save": {
      if (!session || session.version !== message.version) throw new Error("The background save has the wrong version.");
      const snapshot = session.captureSaveSnapshot();
      const saved = await serializeCanonicalSave({ snapshot });
      // Rebase here too: parsing a newly saved package must never run on the UI thread.
      if (saved.path === "selective" && session.beginSaveBaseline(snapshot.version)) {
        const reopened = await parseDocx(saved.buffer.slice(0), { preloadFonts: false });
        session.completeSaveBaseline(snapshot.version, reopened);
      }
      send({ type: "saved", id: message.id, version: snapshot.version, bytes: saved.buffer }, [saved.buffer]);
      return;
    }
  }
}
self.onmessage = (event: MessageEvent<WordSaveRequest>) => {
  queue = queue.then(() => receive(event.data)).catch(error => {
    send({ type: "failed", message: error instanceof Error ? error.message : String(error) });
    // A refused replay invalidates the mirror. The main editor remains the authority.
    self.close();
  });
};
