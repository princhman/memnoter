import type { DocumentViewerProps } from "@/lib/file-viewer";
import { highlight, usePassage } from "@/lib/agent/citation";
import { ArrowLeft, FolderOpen, Pencil, Search } from "lucide-react";
import type { Transaction } from "@tiptap/pm/state";
import { getSchema, type Editor, type JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { Doc } from "yjs";
import { useNavigate } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { DesktopNoteEditor, useNoteEditor } from "@/components/Tiptap";
import { FindBar } from "@/components/find-bar";
import { ProjectName } from "@/components/latex-editor/project-name";
import { PDF_TOOLBAR_ID } from "@/components/pdf-header-actions";
import { FilesContext } from "@/components/saved-image";
import { createTocStore } from "@/components/table-of-contents";
import { ToolButton } from "@/components/ui/tool-button";
import { UndoRedo } from "@/components/undo-redo";
import { Button } from "@/components/ui/button";
import { FIND_EVENT } from "@/lib/app-events";
import { call, fileUrl, isTauri } from "@/lib/backend";
import { toBase64 } from "@/lib/base64";
import { isAudioFile } from "@/lib/card-audio";
import { registerCommand } from "@/lib/commands";
import { documentDisplayName, documentDownloadName } from "@/lib/document-kinds";
import { canRevealDocument, documentPath, renameDocument, revealDocumentLabel, revealOrDownloadDocument } from "@/lib/documents";
import { noteExtensions } from "@/lib/editor-schema";
import { IMAGE_TYPES } from "@/lib/editor-schema/images";
import { jsonToMarkdown } from "@/lib/markdown-export";
import { markdownToJSON } from "@/lib/markdown-paste";
import { queryClient } from "@/lib/query-client";
import { openDocumentSession } from "@/lib/document-session";
import { noteInsertCommands } from "@/components/note-shortcuts";
import "./markdown-document.css";

type Session = ReturnType<typeof openDocumentSession>;
type Model = ReturnType<typeof openMarkdown>;
const format = { file: true };
const noAssetPath = () => "";
let schema: ReturnType<typeof getSchema> | undefined;

function markdownSchema() {
  if (!schema) {
    const scratch = new Doc();
    try { schema = getSchema(noteExtensions({ document: scratch, markdown: true })); }
    finally { scratch.destroy(); }
  }
  return schema;
}

function openMarkdown(bytes: Uint8Array, revision: number, session: Session) {
  const schema = markdownSchema();
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lineEnding = source.includes("\r\n") ? "\r\n" : "\n";
  const leading = source.slice(bom.length).match(/^(?:[ \t]*\r?\n)+(?=[^\s]|[ \t]+\S)/)?.[0] ?? "";
  const ending = source.match(/(?:\r?\n)+$/)?.[0] ?? "";
  // Reuse a block's own text while it still says the same thing. The id is on
  // the node, so equal-looking blocks can't swap text when one is deleted.
  // The prefix keeps a block pasted from another file from matching here.
  const prefix = crypto.randomUUID();
  const originalBlocks = new Map<string, {
    key: string; source: string; type?: string; previousId?: string; separator?: string;
  }>();
  let previousId: string | undefined;
  const json = markdownToJSON(source.slice(bom.length), undefined, {
    ...format,
    onSourceBlock(node, original, separator) {
      const normalized = schema.nodeFromJSON(node).toJSON();
      const key = jsonToMarkdown({ type: "doc", content: [normalized] }, noAssetPath, format);
      const id = `${prefix}:${originalBlocks.size}`;
      node.attrs = { ...node.attrs, sourceBlock: id };
      originalBlocks.set(id, { key, source: original, type: node.type, previousId, separator });
      previousId = id;
    },
  });
  const initial = schema.nodeFromJSON(json);
  initial.check();
  const yDoc = prosemirrorJSONToYDoc(schema, initial.toJSON(), "default");
  let editor: Editor | null = null;
  let current = initial;
  let initialized = false;
  const clipboardImages = new Map<string, Promise<string>>();
  const isComposing = () => !!editor && !editor.isDestroyed && editor.view.composing;
  const save = async () => {
    if (isComposing()) editor?.view.dom.blur();
    const snapshot = current.toJSON();
    const work: Promise<void>[] = [];
    const embed = (node: JSONContent) => {
      const attrs = node.attrs;
      if (attrs?.clipboardImage) {
        const key = attrs.fileId ? `asset:${attrs.fileId}` : String(attrs.src ?? "");
        let image = clipboardImages.get(key);
        if (!image) {
          image = (async () => {
            const source = attrs.fileId
              ? fileUrl(await call<string>("resolve_card_image", { fileId: attrs.fileId }))
              : String(attrs.src ?? "");
            if (!attrs.fileId && !/^(?:https?:\/\/|blob:)/i.test(source)) return source;
            const response = await fetch(source);
            if (!response.ok) throw new Error("Could not read a pasted image");
            return embeddedImage(await response.blob());
          })().catch(reason => {
            clipboardImages.delete(key);
            // Keep a URL that the clipboard supplied if the server blocks
            // cross-origin reads. Module asset paths are local to this app.
            if (!attrs.fileId && /^https?:\/\//i.test(attrs.src ?? "")) return String(attrs.src);
            throw reason;
          });
          clipboardImages.set(key, image);
        }
        work.push(image.then(src => { attrs.fileId = null; attrs.src = src; }));
      }
      node.content?.forEach(embed);
    };
    embed(snapshot);
    await Promise.all(work);
    const result = jsonToMarkdown(snapshot, noAssetPath, {
      ...format,
      sourceForBlock(node, markdown) {
        const block = originalBlocks.get(String(node.attrs?.sourceBlock));
        return block?.key === markdown ? block.source : undefined;
      },
      separatorForBlocks(previous, next) {
        const block = originalBlocks.get(String(next.attrs?.sourceBlock));
        if (!block?.previousId || block.previousId !== previous.attrs?.sourceBlock) return undefined;
        // A single newline may merge blocks if an edit changed their type.
        if (block.separator === "\n" && (
          originalBlocks.get(block.previousId)?.type !== previous.type ||
          block.type !== next.type
        )) return undefined;
        return block.separator;
      },
    });
    return new TextEncoder().encode(bom + leading + result.replace(/\r?\n/g, lineEnding) + ending).buffer as ArrayBuffer;
  };
  return {
    bytes, revision, yDoc, save,
    isComposing,
    bind(next: Editor | null) {
      editor = next;
      if (next) { current = next.state.doc; initialized = true; }
    },
    change(next: Editor) {
      if (!initialized) return;
      current = next.state.doc;
      session.change(save);
    },
  };
}

async function embeddedImage(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let { type } = blob;
  if (!IMAGE_TYPES.includes(type)) {
    const header = String.fromCharCode(...bytes.subarray(0, 12));
    if (header.startsWith("\x89PNG\r\n\x1a\n")) type = "image/png";
    else if (header.startsWith("\xff\xd8\xff")) type = "image/jpeg";
    else if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) type = "image/gif";
    else if (header.startsWith("RIFF") && header.slice(8) === "WEBP") type = "image/webp";
    else throw new Error("The pasted image format cannot be embedded");
  }
  return `data:${type};base64,${toBase64(bytes)}`;
}

async function insertImages(editor: Editor, files: File[], position: number, transfer?: "paste" | "drop") {
  if (files.some(isAudioFile)) toast.error("Markdown files can't hold audio. Add it to a note instead.");
  const { state } = editor;
  const selection = state.selection;
  // Track a drop or paste point across typing while the image bytes are read.
  let target = position;
  const map = ({ transaction }: { transaction: Transaction }) => { target = transaction.mapping.map(target); };
  editor.on("transaction", map);
  try {
    const images = await Promise.all(files.filter(file => IMAGE_TYPES.includes(file.type)).map(async file => ({
      type: "image",
      attrs: { src: await embeddedImage(file), alt: file.name },
    })));
    if (images.length && !editor.isDestroyed && editor.isEditable) {
      const replace = transfer !== "drop" && state === editor.state && selection.from === position;
      editor.chain().focus().insertContentAt(replace ? { from: selection.from, to: selection.to } : target, images).run();
    }
  } catch (error) {
    toast.error(String(error));
  } finally {
    editor.off("transaction", map);
  }
}

function imageSource(source: string, path: string | null) {
  if (/^(?:https?:\/\/|data:image\/[a-z0-9.+-]+;base64,)/i.test(source)) return source;
  if (!path || !source || /^[a-z]+:|^[\\/]/i.test(source)) return null;
  try {
    const relative = decodeURIComponent(source).replace(/\\/g, "/");
    if (relative.startsWith("/") || relative.split("/").includes("..")) return null;
    return fileUrl(path.replace(/[^/\\]+$/, "") + relative);
  } catch { return null; }
}

function MarkdownEditor({ model, editable, root, path, fullscreen, id, onEditor }: {
  model: Model;
  editable: boolean;
  root: { current: HTMLDivElement | null };
  path: string | null;
  fullscreen: boolean;
  id: string;
  onEditor: (editor: Editor | null) => void;
}) {
  const [tocStore] = useState(createTocStore);
  const scroll = useRef<HTMLDivElement>(null);
  const fallbackFiles = useContext(FilesContext);
  const files = useMemo(() => ({
    ...fallbackFiles, flashcards: false, embedImage: embeddedImage,
    resolveImageSrc: (source: string) => imageSource(source, path),
  }), [fallbackFiles, path]);
  const insertOptions = useMemo(() => ({ insertImages, notesShortcuts: true, flashcards: false, sections: false, taskLists: true }), []);
  const editor = useNoteEditor({
    ...model, element: scroll, isSuccess: editable, tocStore,
    markdown: true, insertOptions, insertImages, onChange: model.change,
  });
  useLayoutEffect(() => {
    model.bind(editor);
    onEditor(editor);
    return () => { model.bind(null); onEditor(null); };
  }, [editor, model, onEditor]);
  useEffect(() => {
    if (!editor || !editable || !fullscreen) return;
    const unregister = noteInsertCommands(editor, insertOptions).filter(command => command.id !== "block.drawing")
      .map(command => registerCommand({ ...command, run: () => { command.run(); } }));
    return () => unregister.forEach(remove => remove());
  }, [editor, editable, fullscreen, insertOptions]);
  return <FilesContext.Provider value={files}>
    <div className="relative z-40 h-0 shrink-0"><FindBar scoped={{ editor, root }} /></div>
    <div ref={scroll} className="app-scroll-container min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-8">
      <DesktopNoteEditor editor={editor} tocStore={tocStore} outlineKey={`markdown:${id}`} markdown />
    </div>
  </FilesContext.Provider>;
}

export function MarkdownDocument({ doc, leading, trailing, fullscreen = false }: DocumentViewerProps) {
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);
  usePassage(doc.id, ({ text }) => highlight(root.current?.querySelector(".tiptap"), text));
  const [session] = useState(() => openDocumentSession(doc));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [model, setModel] = useState<Model>();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [owner, setOwner] = useState<Model>();
  const [error, setError] = useState<string>();
  const [path, setPath] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const portal = fullscreen && header;

  useLayoutEffect(() => { setHeader(fullscreen ? document.getElementById(PDF_TOOLBAR_ID) : null); }, [fullscreen]);
  useEffect(() => { void session.refresh(doc); }, [session, doc.id, doc.contentId, doc.available]);
  useEffect(() => {
    if (!isTauri() || !doc.available) return;
    let live = true;
    void documentPath({ id: doc.id }).then(value => { if (live) setPath(value); }, () => { if (live) setPath(null); });
    return () => { live = false; };
  }, [doc.id, doc.available]);

  useEffect(() => {
    const current = session.getSnapshot();
    // Detaching the previous editor can advance the revision before this effect runs.
    if (!current.bytes || current.revision !== snapshot.revision) return;
    setError(undefined);
    try {
      const opened = openMarkdown(current.bytes, current.revision, session);
      setModel(opened);
      return () => opened.yDoc.destroy();
    } catch (reason) {
      setModel(undefined);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [session, snapshot.revision]);

  const active = snapshot.bytes && model?.revision === snapshot.revision ? model : undefined;
  useLayoutEffect(() => {
    if (!active) return;
    let live = true;
    let claimed = false;
    let waiting: Promise<boolean> | null = null;
    const claim = () => {
      if (!live || claimed) return;
      claimed = session.attach(active.save, active.isComposing, active.bytes, active.isComposing);
      if (claimed) setOwner(active);
      else if (session.saving && waiting !== session.saving) {
        waiting = session.saving;
        void waiting.finally(claim);
      }
    };
    claim();
    const remove = session.subscribe(claim);
    return () => {
      live = false;
      remove();
      if (claimed) void session.detach(active.save, () => active.save);
    };
  }, [active, session]);

  useEffect(() => {
    const pagehide = () => { void session.flush(true); };
    const hide = () => { if (document.hidden) pagehide(); };
    const unload = (event: BeforeUnloadEvent) => {
      if (!session.getSnapshot().pending && !active?.isComposing()) return;
      event.preventDefault(); event.returnValue = ""; pagehide();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("beforeunload", unload);
    };
  }, [session, active]);

  const name = documentDisplayName(doc.name);
  const controls = <>
    {editor && <UndoRedo forEditor={editor} />}
    <ToolButton label="Find" disabled={!active} onClick={() => {
      root.current?.querySelector<HTMLElement>(".tiptap")?.focus({ preventScroll: true });
      window.dispatchEvent(new Event(FIND_EVENT));
    }}><Search /></ToolButton>
    <ToolButton label="Rename file" onClick={() => setRenaming(true)}><Pencil /></ToolButton>
    {canRevealDocument() && <ToolButton label={revealDocumentLabel} disabled={!active} onClick={async () => {
      // Save first so the revealed file holds the visible edits.
      try { await revealOrDownloadDocument(() => session.flushForDownload()); }
      catch (reason) { toast.error(String(reason instanceof Error ? reason.message : reason)); }
    }}><FolderOpen /></ToolButton>}
    {trailing}
  </>;
  const problem = error ?? snapshot.error;
  return <div ref={root} data-markdown-document={fullscreen ? "reader" : "pane"} className="relative flex h-full min-h-0 flex-col">
    {portal ? createPortal(controls, portal) : <header className="flex min-h-10 shrink-0 items-center gap-2 px-3">
      {leading ?? <><ToolButton label="Back to files" onClick={() => { void navigate({ to: "/files" }); }}><ArrowLeft /></ToolButton>
        <span className="min-w-0 truncate text-sm">{name}</span></>}
      <span className="flex-1" />
      {controls}
    </header>}
    <ProjectName name={name} title="Rename file" open={renaming} onOpenChange={setRenaming} onRename={async name => {
      await renameDocument({ id: doc.id, name: documentDownloadName(name, "markdown") });
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    }} />
    {problem && <p role="alert" className="shrink-0 px-3 py-1 text-sm text-destructive [overflow-wrap:anywhere]">{problem}</p>}
    {!active && !problem && <p role="status" className="p-8 text-center text-sm text-muted-foreground">Opening Markdown file…</p>}
    {snapshot.error && <Button className="self-start" variant="ghost" size="sm" onClick={() => {
      if (active) void session.flush(true);
      else void session.refresh(doc);
    }}>Retry</Button>}
    {active && owner !== active && !snapshot.downloading && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">Open for editing in another pane</p>}
    {active && <MarkdownEditor key={active.revision} model={active} editable={owner === active && !snapshot.downloading} root={root} path={path} fullscreen={fullscreen} id={doc.id} onEditor={setEditor} />}
  </div>;
}
