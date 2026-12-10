export type DocumentSaveRequest<Batch> =
  | { type: "source"; bytes: Uint8Array }
  | { type: "open"; password?: string }
  | { type: "commit"; batch: Batch }
  | { type: "save"; id: number; version: number };
export type DocumentSaveResponse =
  | { type: "saved"; id: number; version: number; bytes: ArrayBuffer }
  | { type: "failed"; message: string };

export function createDocumentSaveReceiver<Session, Batch>(adapter: {
  open(bytes: ArrayBuffer, password?: string): Promise<Session>;
  commit(session: Session, batch: Batch): void;
  version(session: Session): number;
  save(session: Session): Promise<ArrayBuffer>;
}, send: (message: DocumentSaveResponse, transfer?: Transferable[]) => void) {
  const source: Uint8Array[] = [];
  let session: Session | undefined;
  return async (message: DocumentSaveRequest<Batch>) => {
    switch (message.type) {
      case "source": source.push(message.bytes); return;
      case "open": {
        const bytes = new Uint8Array(source.reduce((size, chunk) => size + chunk.byteLength, 0));
        let offset = 0;
        for (const chunk of source) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        source.length = 0;
        session = await adapter.open(bytes.buffer, message.password);
        return;
      }
      case "commit": {
        if (!session) throw new Error("The background document has not opened.");
        adapter.commit(session, message.batch);
        return;
      }
      case "save": {
        if (!session || adapter.version(session) !== message.version) throw new Error("The background save has the wrong version.");
        const version = adapter.version(session);
        const bytes = await adapter.save(session);
        send({ type: "saved", id: message.id, version, bytes }, [bytes]);
      }
    }
  };
}
