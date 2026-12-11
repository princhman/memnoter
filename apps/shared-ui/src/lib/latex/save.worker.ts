import { createDocumentSaveReceiver } from "../document-save-receiver";
import { installDocumentSaveWorker } from "../document-save-worker";
import { packProject, unpackProject } from "./archive";
import { memoryProject, type LatexProject } from "./project";
export type Batch = { version: number; main: string; changes: [string, string | Uint8Array | null][] };
type Session = { project: LatexProject; version: number; original: { bytes: ArrayBuffer; files: LatexProject["files"]; main: string } };
const receive = createDocumentSaveReceiver<Session, Batch>({
  open: async bytes => {
    const project = await unpackProject(bytes, false, { draft: true });
    return { project, version: 0, original: { bytes, files: new Map(project.files), main: project.mainFile } };
  },
  commit: (session, batch) => {
    const files = new Map(session.project.files);
    for (const [path, value] of batch.changes) { if (value === null) files.delete(path); else files.set(path, value); }
    session.project = memoryProject(files, batch.main); session.version = batch.version;
  },
  version: session => session.version,
  save: session => packProject(session.project, { original: session.original, draft: true }),
}, (message, transfer = []) => self.postMessage(message, { transfer }));
installDocumentSaveWorker(self, Promise.resolve(receive), error => ({ type: "failed", message: error instanceof Error ? error.message : String(error) }));
