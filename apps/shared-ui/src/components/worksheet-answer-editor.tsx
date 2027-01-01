import { registerWorksheetEditor } from "@/editor-host/worksheet-editor";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { MODULE_CONTENT_SYNCED_EVENT } from "@/lib/sync/apply-remote";
import { Pencil } from "lucide-react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import * as Y from "yjs";
import { absolutePositionToRelativePosition, ProsemirrorBinding, relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";
import { noteExtensions, isNoteFromNewerVersion } from "@/lib/editor-schema";
import { isSchemaReadOnly } from "@/lib/guarded-collaboration";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import type { AnswerDocument } from "@/lib/worksheet-session";
import { InlineMathView } from "./inline-math-view";
import { MathBlockView } from "@/lib/editor-schema/math-block-view";
import { MermaidView } from "@/lib/editor-schema/mermaid-view";
import { LatexSuggest } from "./latex-menu";
import { TextBubbleMenu } from "./text-bubble-menu";
import { LinkMenu } from "./link-menu";
import { SlashCommand } from "./slash-menu";
import { FilesContext, SavedImage, InlineImage } from "./saved-image";
import { beginDrawing, commitDrawing, discardEmptyDrawing } from "@/editor-host/drawings";
import { drawingReference } from "@/lib/drawing";
import { acknowledgeDraft, openDraft } from "@/lib/portable-draft";
import { call, capabilities, isNativeHost } from "@/lib/backend";
import type { FileType } from "@/lib/content";
import { assertWritable, writeOperation, type WritePermit } from "@/lib/write-lifecycle";
import { WorksheetDrawings } from "./worksheet-drawings";
import type { Bank } from "@/lib/question-bank";
import { Button } from "./ui/button";

// Same persisted schema and commands as notes, with a private document and no
// note module registration, view persistence, indexing or flashcard side effects.
type DrawingResult = { draftId?: string | null; status: string; source?: FileType; preview?: FileType; width?: number; height?: number; expectedSourceId?: string | null; asCopy: boolean; hasChanges: boolean };
type PendingDrawing = { imageId: string; sourceId: string | null; backgroundFileId?: string; result?: DrawingResult; copyId?: string; anchorId?: string };
type AnswerOwner = { readOnly?: boolean; moduleId: string; attemptId: string; revisionId: string; leafPartId: string; answer?: Bank["answers"][string]; flushDurable: () => Promise<void> };
const ANSWER_ACTIONS = ["Text", "Table", "Bullet list", "Numbered list", "Code block", "Mermaid diagram", "Quote", "Drawing", "Foldable block", "Image", "Inline math", "Math block", "Add row above", "Add row below", "Add column left", "Add column right", "Delete row", "Delete column", "Toggle header row", "Delete table"];
function AnswerEditor({ doc, label, save, flush, owner, autoFocus, placeholder }: { doc: Y.Doc; label: string; save: (doc: Y.Doc) => void; flush: () => void; owner: AnswerOwner; autoFocus?: boolean; placeholder?: string }) {
  const canAnnotateImages = !owner.readOnly && (!isNativeHost() || document.documentElement.classList.contains("native-tablet"));
  const storageKey = `worksheet-inline-drawing:${JSON.stringify([owner.moduleId, owner.attemptId, owner.revisionId, owner.leafPartId])}`;
  const [pending, setPending] = useState<PendingDrawing | null>(() => {
    try { const value = JSON.parse(localStorage.getItem(storageKey) || "null"); return value && typeof value.imageId === "string" && (value.sourceId === null || typeof value.sourceId === "string") ? value : null; } catch { return null; }
  });
  const pendingRef = useRef(pending);
  const [drawingError, setDrawingError] = useState("");
  const busy = useRef(false);
  const mountedEditor = useRef<import("@tiptap/core").Editor | null>(null);
  const lastFocusedEditor = useRef<import("@tiptap/core").Editor | null>(null);
  const [drawingBusy, setDrawingBusy] = useState(false);
  const [files, setFiles] = useState<ReadonlyMap<string, FileType>>(new Map());
  const retain = (value: PendingDrawing) => { pendingRef.current = value; setPending(value); localStorage.setItem(storageKey, JSON.stringify(value)); };
  const clear = () => { pendingRef.current = null; setPending(null); setDrawingError(""); localStorage.removeItem(storageKey); };
  const drawingArgs = (draft: Pick<PendingDrawing, "imageId" | "sourceId">) => ({
    moduleId: owner.moduleId, attemptId: owner.attemptId, revisionId: owner.revisionId,
    leafPartId: owner.leafPartId, imageId: draft.imageId, sourceId: draft.sourceId, displayLabel: label,
  });
  const acknowledgeDrawing = (draft: PendingDrawing, discarded = false) => draft.backgroundFileId
    ? acknowledgeDraft(drawingArgs(draft), draft.result?.draftId ?? openDraft(drawingArgs(draft)).receipt())
    : isNativeHost() ? call("worksheet_drawing_committed", { ...drawingArgs(draft), discarded,
      publishedSourceId: draft.result?.source?.id, publishedPreviewId: draft.result?.preview?.id })
    : call("drawing_committed", { moduleId: owner.moduleId, imageId: draft.imageId, draftId: draft.result?.draftId });
  const hasDrawing = (current: import("@tiptap/core").Editor, draft: PendingDrawing) => {
    let found = false;
    current.state.doc.descendants(node => {
      if (["image", "inlineImage"].includes(node.type.name) && node.attrs.imageId === (draft.anchorId ?? draft.imageId)
        && (draft.backgroundFileId ? node.attrs.fileId === draft.backgroundFileId : drawingReference(node.attrs.drawing))) found = true;
    });
    return found;
  };
  const forgetDeletedDrawing = (draft: PendingDrawing) => {
    clear();
    // Use the native checkpoint cleanup also used after a successful publish.
    // A failed cleanup must never offer a deliberately removed image again.
    void acknowledgeDrawing(draft, true).catch(() => {});
  };
  const saveImage = async (file: File, permit?: WritePermit): Promise<FileType> => {
    assertWritable(permit);
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
    assertWritable(permit);
    const saved = await call<FileType>("save_file", { moduleId: owner.moduleId, bytes, mimeType: file.type });
    setFiles(current => new Map(current).set(saved.id, saved));
    return saved;
  };
  const insertImages = (current: import("@tiptap/core").Editor, images: File[], position: number) => {
    void writeOperation(async permit => {
      const binding: unknown = ySyncPluginKey.getState(current.state)?.binding;
      if (!(binding instanceof ProsemirrorBinding) || binding.doc !== doc) throw new Error("The answer is not ready for images.");
      const destination = absolutePositionToRelativePosition(position, binding.type, binding.mapping);
      const saved = await Promise.all(images.map(file => saveImage(file, permit)));
      assertWritable(permit);
      if (current.isDestroyed || !current.isEditable) throw new Error("The answer was closed before images could be inserted.");
      const target = relativePositionToAbsolutePosition(doc, binding.type, destination, binding.mapping);
      if (target === null) throw new Error("The image destination was removed. Choose another position.");
      current.commands.insertContentAt(target, saved.map(file => ({ type: "image", attrs: { fileId: file.id, imageId: crypto.randomUUID() } })));
    }).catch(cause => setDrawingError(String(cause)));
  };
  const publishDrawing = async (current: import("@tiptap/core").Editor, draft: PendingDrawing) => {
    const result = draft.result!;
    if (!result.source || !result.preview) throw new Error("The drawing save was incomplete. Reopen the local draft.");
    if (current.isDestroyed || !current.isEditable) throw new Error("Reopen this answer to save its drawing draft.");
    const removed = !hasDrawing(current, draft);
    if (removed) draft = { ...draft, copyId: crypto.randomUUID() };
    const imageId = draft.copyId ?? draft.imageId;
    if (draft.copyId && draft.anchorId !== imageId) {
      if (draft.backgroundFileId) {
        current.commands.insertContentAt(current.state.doc.content.size, { type: "image", attrs: { imageId, fileId: draft.backgroundFileId } });
      } else {
        beginDrawing(current, imageId, removed ? current.state.doc.content.size : undefined);
      }
      draft = { ...draft, anchorId: imageId };
      retain(draft);
    }
    commitDrawing(current, { imageId, sourceId: result.source.id, previewId: result.preview.id, expectedSourceId: draft.copyId ? null : result.expectedSourceId ?? null },
      draft.backgroundFileId ? { fileId: draft.backgroundFileId, width: result.width, height: result.height } : undefined);
    if (isNativeHost() && !draft.backgroundFileId) {
      // Reuse the existing image attribute understood by desktop and iOS.
      current.state.doc.descendants((node, position) => {
        if (node.type.name === "image" && node.attrs.imageId === imageId) {
          const attrs = { ...node.attrs, adaptive: true, width: node.attrs.width, height: node.attrs.height };
          if (result.width && result.height) {
            attrs.width = Math.round(node.attrs.width ?? result.width);
            attrs.height = Math.round(attrs.width * result.height / result.width);
          }
          current.view.dispatch(current.state.tr.setNodeMarkup(position, undefined, attrs));
          return false;
        }
      });
    }
    setFiles(previous => new Map(previous).set(result.source!.id, result.source!).set(result.preview!.id, result.preview!));
    await owner.flushDurable();
    await acknowledgeDrawing(draft);
    clear();
  };
  // Registered once per editor; always calls the latest runDrawing closure.
  const runDrawingRef = useRef<(current: import("@tiptap/core").Editor) => Promise<void>>(async () => {});
  const runDrawing = async (current: import("@tiptap/core").Editor, target?: PendingDrawing, retry = false, append = false, inline?: { anchor: HTMLElement; signal: AbortSignal }) => {
    if (busy.current || current.isDestroyed || !current.isEditable) return;
    if (pendingRef.current && pendingRef.current.imageId !== target?.imageId) {
      setDrawingError("Save or reopen the retained local drawing before opening another drawing."); return;
    }
    const retainedBeforeOpen = pendingRef.current !== null;
    busy.current = true; setDrawingBusy(true); setDrawingError("");
    try {
      await writeOperation(async permit => {
        assertWritable(permit);
        if (retry && target?.result) { await publishDrawing(current, target); return; }
        const draft: PendingDrawing = target ? { ...target } : { imageId: crypto.randomUUID(), sourceId: null };
        if (target) current.state.doc.descendants(node => {
          if (node.attrs.imageId === (draft.anchorId ?? draft.imageId)) {
            const saved = drawingReference(node.attrs.drawing);
            if (saved) draft.sourceId = saved.sourceId;
          }
        });
        if (target && !hasDrawing(current, draft)) { forgetDeletedDrawing(draft); return; }
        if (!target) beginDrawing(current, draft.imageId, append ? current.state.doc.content.size : undefined);
        retain(pendingRef.current?.imageId === draft.imageId ? { ...pendingRef.current, ...draft } : draft);
        await owner.flushDurable();
        if (isNativeHost() && !draft.backgroundFileId) {
          // Anchor the real question before the shell gives its lower half to
          // PencilKit. The answer editor stays mounted and owns publication.
          current.commands.blur();
          current.view.dom.closest("section")?.scrollIntoView({ block: "start", behavior: "instant" });
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
        if (draft.backgroundFileId && !inline) throw new Error("Select the image to edit its annotation.");
        const result = draft.backgroundFileId
          ? await (await import("./portable-drawing")).openPortableDrawing({ ...drawingArgs(draft), backgroundFileId: draft.backgroundFileId, inline })
          : await call<DrawingResult>(isNativeHost() ? "worksheet_drawing_open" : "edit_drawing", drawingArgs(draft));
        assertWritable(permit);
        const latest = mountedEditor.current;
        if (!latest || latest.isDestroyed) throw new Error("Reopen this answer to save its drawing draft.");
        if (result.status === "save") {
          const updated = { ...draft, result, copyId: result.asCopy ? crypto.randomUUID() : undefined };
          retain(updated);
          await publishDrawing(latest, updated);
        } else if (["empty", "discarded", "unchanged"].includes(result.status) || result.status === "cancel" && !result.hasChanges) {
          if (!draft.backgroundFileId) { discardEmptyDrawing(latest, draft.imageId); await owner.flushDurable(); }
          clear();
        } else if (result.status === "active" && !retainedBeforeOpen) {
          if (!target) { discardEmptyDrawing(latest, draft.imageId); await owner.flushDurable(); }
          clear();
        }
      });
    } catch (cause) {
      const retained = pendingRef.current;
      if (retained?.backgroundFileId && !retained.result && !openDraft(drawingArgs(retained)).retained) {
        clear();
        setDrawingError(String(cause));
      } else if (retained) setDrawingError(`${String(cause)} Your local drawing draft is retained.`);
    }
    finally { busy.current = false; setDrawingBusy(false); }
  };
  const editor = useEditor({
    editable: !owner.readOnly,
    autofocus: autoFocus && !owner.readOnly ? "end" : false,
    extensions: noteExtensions({ document: doc, reduced: true, fragment: doc.getXmlFragment("default"), insertImages, ui: {
      savedImage: SavedImage, inlineImage: InlineImage,
      inlineMath: InlineMathView, mathBlock: MathBlockView, mermaidView: MermaidView, menus: [LatexSuggest, SlashCommand.configure({ insertImages, nativeDrawing: isNativeHost(), insertDrawing: current => { void runDrawing(current); }, allowedActions: ANSWER_ACTIONS, flashcards: false })],
    } }),
    editorProps: { attributes: state => ({
      class: "tiptap worksheet-answer-input",
      "aria-label": `Your answer for question ${label}`,
      "data-answer-empty": String(state.doc.childCount === 1 && state.doc.firstChild?.type.name === "paragraph" && state.doc.firstChild.content.size === 0),
      "data-placeholder": owner.readOnly ? "No written answer" : placeholder ?? (capabilities.worksheetDrawing
        ? "Type your answer here, or type /drawing to insert a drawing."
        : "Type your answer here."),
      autocapitalize: "off", autocorrect: "off",
    }) },
    onFocus: ({ editor }) => { lastFocusedEditor.current = editor; },
    onBlur: flush,
    onUpdate: ({ transaction }) => {
      // Hydrating a synced document can add a trailing paragraph. Persist
      // editor edits and undo/redo, without creating a draft on read or focus.
      const sync = transaction.getMeta(ySyncPluginKey);
      if (transaction.docChanged && (!sync?.isChangeOrigin || sync.isUndoRedoOperation)) save(doc);
    },
  }, [doc]);
  useLayoutEffect(() => {
    mountedEditor.current = editor;
    return () => { mountedEditor.current = null; };
  }, [editor]);
  useEffect(() => {
    const anchor = () => {
      if (!busy.current || !editor || editor.isDestroyed) return;
      requestAnimationFrame(() => editor.view.dom.closest("section")?.scrollIntoView({ block: "start", behavior: "instant" }));
    };
    window.addEventListener("worksheet-drawer-resized", anchor);
    return () => window.removeEventListener("worksheet-drawer-resized", anchor);
  }, [editor]);
  runDrawingRef.current = current => runDrawing(current);
  useEffect(() => editor && !owner.readOnly ? registerWorksheetEditor(editor, owner.moduleId, storageKey, capabilities.worksheetDrawing ? () => { void runDrawingRef.current(editor); } : undefined) : undefined, [editor, owner.moduleId, owner.readOnly]);
  const inlineSources = useEditorState({ editor, selector: ({ editor }) => {
    const ids: string[] = [];
    editor.state.doc.descendants(node => { const drawing = drawingReference(node.attrs.drawing); if (drawing?.sourceId) ids.push(drawing.sourceId); });
    return ids;
  } }) ?? [];
  useEffect(() => {
    if (!editor) return;
    const reconcile = () => {
      const draft = pendingRef.current;
      if (draft && !busy.current && !editor.isDestroyed && !isSchemaReadOnly(editor) && !hasDrawing(editor, draft)) forgetDeletedDrawing(draft);
    };
    // The shared image menu, keyboard deletion and range deletion all arrive
    // here as document updates. While the drawing is open, publication handles
    // an embed removed by a synced answer refresh.
    reconcile();
    editor.on("update", reconcile);
    return () => { editor.off("update", reconcile); };
  }, [editor]);
  const blocked = useEditorState({ editor, selector: ({ editor }) => isSchemaReadOnly(editor) }) ?? false;
  useEffect(() => watchWriteAdmission(admissionBlocked => {
    if (editor && !editor.isDestroyed) editor.setEditable(!owner.readOnly && !admissionBlocked && !isSchemaReadOnly(editor), false);
  }), [editor, owner.readOnly]);
  const [recoverable, setRecoverable] = useState(false);
  useEffect(() => {
    if (owner.readOnly || !pending || drawingBusy || !editor) return;
    // A publication receipt remains recoverable until durable save and native acknowledgement.
    if (pending.result) { setRecoverable(true); return; }
    if (pending.backgroundFileId) {
      const hasDraft = !!openDraft(drawingArgs(pending)).retained;
      setRecoverable(hasDraft);
      if (!hasDraft) clear();
      return;
    }
    if (!isNativeHost()) return;
    let cancelled = false;
    setRecoverable(false);
    let sourceId = pending.sourceId;
    editor.state.doc.descendants(node => {
      if (node.attrs.imageId === (pending.anchorId ?? pending.imageId)) sourceId = drawingReference(node.attrs.drawing)?.sourceId ?? sourceId;
    });
    void call<boolean>("worksheet_drawing_has_draft", { ...drawingArgs(pending), sourceId }).then(hasDraft => {
      if (cancelled) return;
      setRecoverable(hasDraft);
      if (!hasDraft) clear();
    }).catch(() => { /* Retain recovery metadata until native storage can be checked. */ });
    return () => { cancelled = true; };
  }, [pending, drawingBusy, editor]);
  return <div data-worksheet-answer={JSON.stringify([owner.moduleId, owner.attemptId, owner.revisionId, owner.leafPartId])}>
    {blocked && <p role="alert" className="text-sm text-destructive">This answer contains content from a newer app version. Update the app to edit it. The original is retained.</p>}
    <div hidden={blocked}>
      <FilesContext.Provider value={{ moduleId: owner.moduleId, files, flashcards: false, worksheet: true, saveImage,
        readImage: async fileId => { const read = await call<{ bytes: number[]; file_type: string }>("read_file", { moduleId: owner.moduleId, fileId }); return new Blob([new Uint8Array(read.bytes)], { type: read.file_type }); },
        editDrawing: !owner.readOnly && capabilities.worksheetDrawing ? (imageId, sourceId) => { if (editor) void runDrawing(editor, { imageId, sourceId }); } : undefined,
        annotateImage: canAnnotateImages ? async (imageId, backgroundFileId, sourceId, inline) => {
          if (editor) await runDrawing(editor, { imageId, backgroundFileId, sourceId }, false, false, inline);
        } : undefined,
        unsavedDrawingId: pending && !drawingBusy && (!isNativeHost() || recoverable) ? pending.anchorId ?? pending.imageId : null }}>
        <div className="worksheet-answer-field">
          <EditorContent editor={editor} />
          {!owner.readOnly && isNativeHost() && <Button
            type="button"
            size="icon"
            variant="ghost"
            className="worksheet-drawing-shortcut text-muted-foreground"
            aria-label="Insert drawing"
            disabled={!editor || drawingBusy || !!pending}
            onPointerDown={event => event.preventDefault()}
            onClick={() => {
              if (!editor) return;
              const activeAnswer = editor.view.dom.ownerDocument.activeElement;
              if (activeAnswer instanceof HTMLElement && activeAnswer !== editor.view.dom && activeAnswer.matches(".worksheet-answer-input")) {
                activeAnswer.blur();
              }
              void runDrawing(editor, undefined, false, lastFocusedEditor.current !== editor);
            }}
          ><Pencil aria-hidden="true" /></Button>}
        </div>
      </FilesContext.Provider>
      {/* As in notes: on iPad the native bar above the keyboard formats, so no web bubble. */}
      {!owner.readOnly && !isNativeHost() && <>
        <TextBubbleMenu editor={editor} flashcards={false} />
        <LinkMenu editor={editor} />
      </>}
      {/* Open the drawing itself to resume. A failed publication keeps its retry action. */}
      {!owner.readOnly && pending?.result && (!isNativeHost() || recoverable) && !drawingBusy && capabilities.worksheetDrawing &&
        <Button size="sm" variant="ghost" onClick={() => { if (editor) void runDrawing(editor, pending, true); }}>Retry drawing save</Button>}
      {drawingError && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{drawingError}</p>}
      <WorksheetDrawings {...owner} inlineSources={inlineSources} />
    </div>
  </div>;
}
export function answerHasContent(fragment: Y.XmlFragment): boolean {
  return fragment.toArray().some(node => node instanceof Y.XmlText ? node.toDelta().some((delta: { insert?: unknown }) => typeof delta.insert === "string" && delta.insert.trim().length > 0)
    : node instanceof Y.XmlElement && (["image", "inlineImage", "horizontalRule", "mention", "pdfTextQuote"].includes(node.nodeName) || answerHasContent(node)));
}
export function WorksheetAnswerEditor({ label, load, refresh, save, flush, autoFocus, placeholder, hasDraft, ...owner }: AnswerOwner & {
  label: string;
  autoFocus?: boolean;
  placeholder?: string;
  hasDraft?: boolean;
  load: () => Promise<AnswerDocument & { legacyDraft?: string }>;
  refresh?: (expected: string, isCurrent: () => boolean, apply: (loaded: AnswerDocument) => void) => Promise<boolean>;
  save: (document: number[], expected: string, text: string, hasContent: boolean) => void;
  flush: () => void;
}) {
  const callbacks = useRef({ load, refresh, save, flush, readOnly: owner.readOnly });
  callbacks.current = { load, refresh, save, flush, readOnly: owner.readOnly };
  const [answer, setAnswer] = useState<{ doc: Y.Doc; expected: string } | null>(null);
  const saveAnswer = (doc: Y.Doc, expected: string) => {
    if (callbacks.current.readOnly || isNoteFromNewerVersion(doc)) return;
    const fragment = doc.getXmlFragment("default");
    callbacks.current.save(Array.from(Y.encodeStateAsUpdate(doc)), expected, fragment.toString(), answerHasContent(fragment));
  };
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const resumeRefresh = useRef<(() => void) | null>(null);
  useEffect(() => {
    let active = true;
    setError("");
    let expected: string | undefined;
    let remoteVersion = 0;
    let refreshedVersion = 0;
    const install = (loaded: AnswerDocument & { legacyDraft?: string }, fromSync = false) => {
      expected = loaded.expected;
      const document = new Y.Doc();
      Y.applyUpdate(document, new Uint8Array(loaded.document));
      const fragment = document.getXmlFragment("default");
      // Deliberately migrate only the backend-confirmed legacy plain shape.
      // Literal dollars/HTML/newlines remain literal text, never parsed markup.
      if (loaded.plainText !== null) {
        const text = loaded.legacyDraft ?? loaded.plainText;
        document.transact(() => {
          fragment.delete(0, fragment.length);
          const paragraph = new Y.XmlElement("paragraph");
          fragment.insert(0, [paragraph]);
          if (text) { const child = new Y.XmlText(); paragraph.insert(0, [child]); child.insert(0, text); }
        });
      }
      if (!fromSync && loaded.plainText !== null && (loaded.legacyDraft !== undefined || loaded.plainText.length > 0)) {
        saveAnswer(document, loaded.expected);
      }
      // Swap the editor before another input can reach the retired document.
      const next = { doc: document, expected: loaded.expected };
      if (fromSync) flushSync(() => setAnswer(next));
      else setAnswer(next);
    };
    const refreshDocument = () => {
      if (expected === undefined || remoteVersion === refreshedVersion) return;
      const version = remoteVersion;
      void callbacks.current.refresh?.(expected, () => active && version === remoteVersion, loaded => install(loaded, true)).then(refreshed => {
        if (refreshed) refreshedVersion = Math.max(refreshedVersion, version);
      }).catch(cause => console.error("Could not refresh synced worksheet answer:", cause));
    };
    const onRemote = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== owner.moduleId) return;
      remoteVersion++;
      refreshDocument();
    };
    resumeRefresh.current = refreshDocument;
    window.addEventListener(MODULE_CONTENT_SYNCED_EVENT, onRemote);
    void callbacks.current.load().then(loaded => {
      if (!active) return;
      install(loaded);
      if (remoteVersion) refreshDocument();
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => {
      active = false;
      resumeRefresh.current = null;
      window.removeEventListener(MODULE_CONTENT_SYNCED_EVENT, onRemote);
      callbacks.current.flush();
      // TipTap owns its binding cleanup; this answer document is private to this editor.
    };
  }, [retry, owner.moduleId]);
  useEffect(() => {
    if (!hasDraft) resumeRefresh.current?.();
  }, [hasDraft]);
  if (error) return <div role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error} <Button size="sm" variant="ghost" onClick={() => setRetry(value => value + 1)}>Retry opening answer</Button></div>;
  return answer ? <AnswerEditor doc={answer.doc} label={label} owner={owner} autoFocus={autoFocus} placeholder={placeholder}
    save={doc => { if (doc === answer.doc) saveAnswer(doc, answer.expected); }} flush={() => callbacks.current.flush()} /> : <p role="status" className="text-sm text-muted-foreground">Loading answer…</p>;
}
