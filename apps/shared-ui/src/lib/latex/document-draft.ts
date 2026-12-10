import type { openDocument } from "../word-document-session";
import type { LatexProject } from "./project";
import { projectSaver } from "./save";
type Session = ReturnType<typeof openDocument>;
const drafts = new Map<Session, LatexDraft>();

// This owns canonical edits independently of React and the last successful ZIP.
export class LatexDraft {
  private owner: symbol | null = null;
  private released = false;
  private disposed = false;
  private saver: ReturnType<typeof projectSaver> | undefined;
  private initial: { files: ReadonlyMap<string, string | Uint8Array>; main: string };
  private imports = new Set<Promise<void>>();
  private listeners = new Set<() => void>();
  private unsubscribe: () => void;
  private hide = () => { if (document.hidden) void this.session.flush(true); };
  private pagehide = () => { void this.session.flush(true); };
  private beforeunload = (event: BeforeUnloadEvent) => {
    if (!this.session.getSnapshot().pending) return;
    event.preventDefault(); event.returnValue = "";
    void this.session.flush(true);
  };
  constructor(readonly session: Session, readonly project: LatexProject, private bytes: Uint8Array, readonly revision: number) {
    document.addEventListener("visibilitychange", this.hide);
    window.addEventListener("pagehide", this.pagehide);
    window.addEventListener("beforeunload", this.beforeunload);
    this.initial = { files: new Map(project.files), main: project.mainFile };
    this.unsubscribe = session.subscribe(() => {
      this.listeners.forEach(listener => listener());
      if (this.released && !this.owner && !session.getSnapshot().pending) void Promise.resolve(session.saving).then(() => this.finish());
    });
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  capture = async () => {
    await Promise.all(this.imports);
    try { return await (this.saver ??= projectSaver(this.bytes, this.project, this.initial)).save(); }
    catch (error) { this.saver?.dispose(); this.saver = undefined; throw error; }
  };
  claim(owner: symbol) {
    if (this.disposed || this.revision !== this.session.getSnapshot().revision || this.owner && this.owner !== owner) return false;
    if (!this.session.attach(this.capture)) return false;
    this.owner = owner; this.released = false; return true;
  }
  change = () => this.session.change(this.capture);
  trackImport = (work: Promise<void>) => {
    this.imports.add(work); this.change();
    void work.finally(() => this.imports.delete(work)).catch(() => {});
  };
  release(owner: symbol) {
    if (this.owner !== owner) return;
    // Materialize while CodeMirror is still alive; retries never touch a dead view.
    for (const path of this.project.files.keys()) if (this.project.isText(path)) {
      const text = this.project.read(path); if (typeof text === "string") this.project.write(path, text);
    }
    this.owner = null; this.released = true;
    // Keep the serializer attached on failure so the shared retry/quit machinery
    // can save the retained draft even if its editor is never reopened.
    void this.session.flush(true).then(ok => { if (ok) return this.finish(); });
    this.listeners.forEach(listener => listener());
  }
  private async finish() {
    if (this.disposed || this.owner || this.session.getSnapshot().pending) return;
    const ok = await this.session.detach(this.capture);
    if (!ok || this.owner || this.session.getSnapshot().pending) return;
    this.disposed = true; this.unsubscribe();
    document.removeEventListener("visibilitychange", this.hide);
    window.removeEventListener("pagehide", this.pagehide);
    window.removeEventListener("beforeunload", this.beforeunload); this.saver?.dispose();
    if (drafts.get(this.session) === this) drafts.delete(this.session);
  }
}
export function pendingLatexDraft(session: Session) { return session.getSnapshot().pending ? drafts.get(session) : undefined; }
export function openLatexDraft(session: Session, project: LatexProject, bytes: Uint8Array, revision: number) {
  const existing = drafts.get(session);
  if (existing && existing.revision === revision) return existing;
  const draft = new LatexDraft(session, project, bytes, revision); drafts.set(session, draft); return draft;
}
