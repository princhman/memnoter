import { audioInline, audioMime, isAudioFile, MAX_AUDIO_BYTES, storedAudioMime } from "./card-audio";
import { toast } from "sonner";
import { sectionBlockAt } from "./section-order";
import { appStore } from "./store";
import { isStaticRaster } from "./image-correction";
import type { ImageTransfer } from "./editor-schema";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { TextSelection } from "@tiptap/pm/state";
import { CommandManager, type Editor } from "@tiptap/core";
import { addLineAfterInsertedBlock } from "./editor-schema/image-plugins";
import { changesOutsideSection, getFocusedSectionRange, sectionContainsRange } from "./section-focus";
import * as Y from "yjs";
import { absolutePositionToRelativePosition, ProsemirrorBinding, relativePositionToAbsolutePosition, ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { call as invoke } from "./backend";
import { applyPendingSaves, enqueueNoteUpdate, saveQueue } from "./saves";
import { imageFilesOperation, assertWritable, isWriteAdmitted, MUTATIONS, type WritePermit } from "./write-lifecycle";
import { applySavedContent, openNoteDocument, cleanupOpenedNote, noteContentQuery, acknowledgeCompaction, contentKey, LOAD_ORIGIN, patchContent, type ContentUpdate, type FileType, type GetContentResponse } from "./content";

import type { CardTransfer, WithCardTransfers } from "./cloze-clipboard";
import { changedRanges } from "./cards";
import { parsePdfSource, quoteTarget } from "./pdf-quote";
import { pdfQuoteStore, type PdfTextQuotePart, type QuoteDraft } from "./pending-pdf-quote";

// Every load (opening a note, the palette outline, indexing) replays the
// unmerged updates; 231 of them cost a large note ~50ms and ~0.5MB of IPC.
const COMPACTION_THRESHOLD = 50;
const COMPACTION_IDLE_MS = 3_000;

export function useNoteDocument(moduleId: string) {
  const { doc: yDoc, changes, keep } = useMemo(() => openNoteDocument(moduleId, saveQueue.pending(moduleId).length > 0), [moduleId]);
  const pendingMoves = useRef<CardTransfer[]>([]);
  const withCardTransfers: WithCardTransfers = useCallback((moves, dispatch) => {
    pendingMoves.current = moves;
    try { dispatch(); }
    finally { pendingMoves.current = []; }
  }, []);
  const persistenceTarget = useRef<Y.Doc | null>(null);
  const queryClient = useQueryClient();

  const editorRef = useRef<Editor | null>(null);
  const { isSuccess, data, error: loadError } = useQuery(noteContentQuery(moduleId));

  const filesById = useMemo(() => {
    const map = new Map<string, FileType>();

    for (const file of data?.files ?? []) {
      map.set(file.id, file);
    }

    return map;
  }, [data?.files]);

  const compactionMutation = useMutation({
    mutationKey: [MUTATIONS.compactContent, moduleId],
    mutationFn: async ({
      newState,
      updateId,
    }: {
      newState: Uint8Array;
      updateId: number;
      representedUpdates: ContentUpdate[];
    }) => {
      assertWritable();
      await invoke("save_compaction", { moduleId, newState: Array.from(newState), updateId });
    },
    onSuccess: (_, { newState, updateId, representedUpdates }) => {
      acknowledgeCompaction(moduleId, newState, representedUpdates);
      patchContent(moduleId, oldContent => ({
        state: newState,
        updates: oldContent.updates.filter(update => update.id > updateId),
        files: oldContent.files,
      }));
    },
  });

  const uploadFileMutation = useMutation({
    mutationKey: [MUTATIONS.uploadFile],
    mutationFn: async ({ file, permit, mimeType = file.type }: { file: File; permit?: WritePermit; mimeType?: string }) => {
      assertWritable(permit);
      const buffer = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buffer));

      assertWritable(permit);
      return invoke<FileType>("save_file", {
        moduleId,
        bytes,
        mimeType,
      });
    },
    onSuccess: (update) => {
      patchContent(moduleId, oldContent => ({ ...oldContent, files: [...oldContent.files, update] }));
    },
  });

  // applying updates; before paint, so a switched-to note never shows empty
  useLayoutEffect(() => {
    if (!data) return;

    // Query publication reconciles saves completed during the read. Include
    // any edits still queued before checking which files the note references.
    applySavedContent(yDoc, data);
    applyPendingSaves(yDoc, saveQueue.pending(moduleId));
    void cleanupOpenedNote(moduleId, data, yDoc);
  }, [data, moduleId, yDoc]);

  // attaching updater
  useEffect(() => {
    if (!isSuccess) return;

    const handleUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === LOAD_ORIGIN) return;
      const moves = pendingMoves.current;
      pendingMoves.current = [];
      enqueueNoteUpdate(yDoc, moduleId, Array.from(update), moves);
    };

    persistenceTarget.current = yDoc;
    yDoc.off("update", keep);
    for (const update of changes.splice(0)) {
      enqueueNoteUpdate(yDoc, moduleId, update);
    }
    yDoc.on("update", handleUpdate);
    return () => {
      persistenceTarget.current = null;
      yDoc.on("update", keep);
      yDoc.off("update", handleUpdate);
      // Leaving the note: retry any failed saves now rather than after backoff.
      saveQueue.retryNow();
    };
  }, [isSuccess, moduleId, yDoc, keep, changes]);

  async function insertImages(
    currentEditor: Editor,
    files: File[],
    position: number,
    transfer?: ImageTransfer,
    audioOnly = false,
  ): Promise<boolean> {
    if (currentEditor.isDestroyed || !currentEditor.isEditable) return false;
    files = files.filter(file => {
      if (!audioOnly && !isAudioFile(file)) return true;
      if (!audioMime(file.name, file.type)) toast.error(`“${file.name}” uses an unsupported audio format.`);
      else if (!file.size || file.size > MAX_AUDIO_BYTES) toast.error(`“${file.name}” must be between 1 byte and 10 MB.`);
      else return true;
      return false;
    });
    if (!files.length) return false;
    const hasAudio = files.some(isAudioFile);
    const { state } = currentEditor;
    const binding: unknown = ySyncPluginKey.getState(state)?.binding;
    if (!(binding instanceof ProsemirrorBinding) || binding.doc !== yDoc) return false;
    const section = getFocusedSectionRange(state);
    const $heading = section ? state.doc.resolve(section.from) : null;
    // The binding keeps the same Yjs heading item when peer edits move it.
    const heading = $heading ? sectionBlockAt(binding.type, $heading.index()) : null;
    // Put images from the start of the title after the heading. Anchor to the
    // heading's trailing edge so a peer's new chapter cannot move the destination.
    const afterTitle = $heading && heading instanceof Y.XmlElement && position >= $heading.pos && position <= $heading.pos + 1;
    let destination: Y.RelativePosition = afterTitle
      ? Y.createRelativePositionFromTypeIndex(binding.type, binding.type.toArray().indexOf(heading) + 1, -1)
      : absolutePositionToRelativePosition(position, binding.type, binding.mapping);

    // Only replace the original text, once, after the first upload succeeds.
    // A peer can move or edit the selection while the image is being saved.
    const selection = state.selection;
    const replacement = transfer === "paste" && !afterTitle && selection instanceof TextSelection && !selection.empty
      ? {
          end: absolutePositionToRelativePosition(selection.to, binding.type, binding.mapping),
          content: state.doc.slice(selection.from, selection.to),
        }
      : null;
    let insertedCount = 0;
    const prepareInsertion = (file: File, fileId?: string, adaptive = false) => {
      const { state } = currentEditor;
      const range = getFocusedSectionRange(state);
      const position = relativePositionToAbsolutePosition(yDoc, binding.type, destination, binding.mapping);
      if (position === null) throw new Error("The attachment destination was removed.");
      const end = replacement && insertedCount === 0
        ? relativePositionToAbsolutePosition(yDoc, binding.type, replacement.end, binding.mapping)
        : null;
      // Never overwrite text edited since paste, even if the endpoints survive.
      const to = replacement && end !== null && end > position && state.doc.slice(position, end).eq(replacement.content)
        ? end : position;
      if ((section && (!range || !(heading instanceof Y.XmlElement) ||
            binding.mapping.get(heading) !== state.doc.nodeAt(range.from))) ||
          (range && !sectionContainsRange(range, { from: position, to }))) {
        throw new Error("The attachment destination is outside the focused section.");
      }
      const tr = state.tr;
      const audio = audioMime(file.name, file.type);
      const parent = state.doc.resolve(position).parent;
      if (audio && parent.isTextblock && !parent.type.contentMatch.matchType(state.schema.nodes.inlineImage)) {
        throw new Error("Place audio in a note paragraph or card.");
      }
      const content = audio ? audioInline(fileId, file.name, audio)
        : { type: "image", attrs: { fileId, alt: file.name, adaptive } };
      const inserted = new CommandManager({ editor: currentEditor }).createChain(tr)
        .insertContentAt({ from: position, to }, content).run();
      if (!inserted || !tr.docChanged) throw new Error("Could not insert the uploaded attachment.");
      let nextPosition = tr.mapping.map(to);
      // A block image can split its line, leaving the mapped point before it.
      // Continue after the image itself so a batch keeps its order.
      if (!audio) for (const range of changedRanges(tr.mapping.maps)) {
        tr.doc.nodesBetween(range.from, range.to, (node, pos) => {
          if (node.type.name === "image" && node.attrs.fileId === fileId && pos >= range.from && pos + node.nodeSize <= range.to) {
            nextPosition = pos + node.nodeSize;
          }
        });
      }
      if (!audio && insertedCount === files.length - 1) addLineAfterInsertedBlock(tr);
      if (range && changesOutsideSection(tr, range)) {
        throw new Error("The attachment destination is outside the focused section.");
      }
      return { tr, nextPosition };
    };
    const adapt = transfer !== undefined && appStore.state.autoCorrectPastedImages;
    const checkTarget = (permit: WritePermit) => {
      assertWritable(permit);
      if (persistenceTarget.current !== yDoc || currentEditor.isDestroyed) {
        throw new Error("The original note is closed. Reopen it and add the remaining attachments, then discard this failed operation.");
      }
    };
    return imageFilesOperation(files, {
      checkTarget,
      upload: async (file, permit) => {
        const audio = audioMime(file.name, file.type);
        const adaptive = !audio && adapt && await isStaticRaster(file).catch(() => false);
        checkTarget(permit);
        prepareInsertion(file);
        const saved = await uploadFileMutation.mutateAsync({ file, permit, mimeType: audio ? storedAudioMime(audio) : file.type });
        return { id: saved.id, adaptive };
      },
      insert: (saved, file) => {
        const { tr, nextPosition } = prepareInsertion(file, saved.id, saved.adaptive);
        currentEditor.view.dispatch(tr);
        if (currentEditor.state.doc === tr.before) throw new Error("Could not insert the uploaded attachment.");
        insertedCount++;
        destination = absolutePositionToRelativePosition(nextPosition, binding.type, binding.mapping);
      },
    })
      .then(() => true, error => {
        if (hasAudio) toast.error(error instanceof Error ? error.message : "Could not insert audio.");
        else console.error("Failed to insert image:", error);
        return false;
      });
  }

  const insertQuote = useCallback((currentEditor: Editor, draft: Extract<QuoteDraft, { kind: "image" }>,
    target: { position: number } | { headingId: string | null }, onInserted: () => void, onDisposed: () => void) => {
    const { file, source } = draft;
    const ownsEditor = () => persistenceTarget.current === yDoc &&
      editorRef.current === currentEditor && !currentEditor.isDestroyed &&
      ySyncPluginKey.getState(currentEditor.state)?.doc === yDoc;
    if (!isWriteAdmitted() || !isSuccess || !ownsEditor() || !currentEditor.isEditable) {
      return Promise.reject(new Error("The destination note is not ready for editing. Try again when saving is available."));
    }
    const parsedSource = parsePdfSource(source);
    if (!parsedSource) return Promise.reject(new Error("The quote source is invalid. Select the region again."));
    if ("position" in target && (!Number.isSafeInteger(target.position) || target.position < 0 || target.position > currentEditor.state.doc.content.size)) {
      return Promise.reject(new Error("The quote insertion point is invalid. Choose another position."));
    }
    const destination = quoteTarget(currentEditor, target);
    let inserted = false;
    const setStatus = (status: "saving" | "error", error?: unknown) => {
      pdfQuoteStore(moduleId).setState(current => current?.id === draft.id && current.moduleId === moduleId
        ? { ...current, status, error: error === undefined ? undefined : error instanceof Error ? error.message : String(error) }
        : current);
    };
    const attempt = <T,>(action: () => T): T => {
      try { return action(); }
      catch (error) { setStatus("error", error); throw error; }
    };
    return imageFilesOperation([file], {
      checkTarget: permit => attempt(() => {
        setStatus("saving");
        assertWritable(permit);
        // Admission may make the editor read-only while draining admitted work.
        if (!ownsEditor() || (isWriteAdmitted() && !currentEditor.isEditable)) {
          throw new Error("The original note is closed or read-only. Discard this failed operation, then choose the quote destination again.");
        }
      }),
      upload: async (image, permit) => {
        try { return await uploadFileMutation.mutateAsync({ file: image, permit }); }
        catch (error) { setStatus("error", error); throw error; }
      },
      insert: saved => attempt(() => {
        if (inserted) return;
        const before = currentEditor.state.doc;
        const accepted = currentEditor.chain().insertContentAt(destination.resolve(), {
          type: "image", attrs: { fileId: saved.id, imageId: crypto.randomUUID(), alt: file.name, pdfSource: parsedSource },
        }).command(({ tr }) => { addLineAfterInsertedBlock(tr); return true; }).run();
        if (!accepted || before.eq(currentEditor.state.doc)) throw new Error("Could not insert the quote.");
        inserted = true;
      }),
      dispose: () => {
        destination.dispose();
        // Completion is recorded before UI notification; discard keeps the draft.
        try { if (inserted) onInserted(); }
        finally { onDisposed(); }
      },
    });
  }, [yDoc, moduleId, isSuccess, uploadFileMutation.mutateAsync]);

  const insertTextQuote = useCallback((currentEditor: Editor, parts: readonly PdfTextQuotePart[],
    target: { position: number } | { headingId: string | null }) => {
    if (!isWriteAdmitted() || !isSuccess || persistenceTarget.current !== yDoc ||
      editorRef.current !== currentEditor || currentEditor.isDestroyed || !currentEditor.isEditable ||
      ySyncPluginKey.getState(currentEditor.state)?.doc !== yDoc) {
      throw new Error("The destination note is not ready for editing. Try again when saving is available.");
    }
    if ("position" in target && (!Number.isSafeInteger(target.position) || target.position < 0 || target.position > currentEditor.state.doc.content.size)) {
      throw new Error("The quote insertion point is invalid. Choose another position.");
    }
    if (!parts.length) throw new Error("Select text in the PDF first.");
    const content = parts.map(part => {
      const source = parsePdfSource(part.source);
      if (!source || typeof part.text !== "string" || !part.text.trim()) throw new Error("The quote is invalid. Select the text again.");
      return {
        type: "pdfTextQuote",
        attrs: { quoteId: crypto.randomUUID(), pdfSource: source },
        content: (part.content ?? part.text.split(/\r?\n/).map(text => text ? [text] : [])).map(segments => ({
          type: "paragraph", content: segments.map(segment => typeof segment === "string" ? { type: "text", text: segment } : {
            // Quotes hold paragraphs only, so a displayed formula is an inline one in display style.
            type: "inlineMath", content: [{ type: "text", text: segment.display ? `\\displaystyle ${segment.tex}` : segment.tex }],
          }),
        })),
      };
    });
    const destination = quoteTarget(currentEditor, target);
    try {
      assertWritable();
      const position = destination.resolve();
      const undoManager = yUndoPluginKey.getState(currentEditor.state)?.undoManager;
      undoManager?.stopCapturing();
      const before = currentEditor.state.doc;
      const accepted = currentEditor.chain().insertContentAt(position, content)
        .command(({ tr }) => { addLineAfterInsertedBlock(tr); return true; }).run();
      if (!accepted || before.eq(currentEditor.state.doc)) {
        throw new Error("Could not insert the quote. Try again.");
      }
      undoManager?.stopCapturing();
    } finally {
      destination.dispose();
    }
  }, [yDoc, isSuccess]);

  // compaction listener
  useEffect(() => {
    if (!data || data.updates.length < COMPACTION_THRESHOLD) {
      return;
    }

    if (compactionMutation.isPending) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      // read the latest cache rather than using possibly stale effect data.
      const currentContent = queryClient.getQueryData<GetContentResponse>(contentKey(moduleId));

      if (
        !currentContent ||
        currentContent.updates.length < COMPACTION_THRESHOLD
      ) {
        return;
      }

      // do not compact while an update is still queued or being persisted;
      // compaction drops saved updates by id, which a queued one lacks yet.
      if (!isWriteAdmitted() || !saveQueue.isIdle(moduleId)) {
        return;
      }

      // isPending is per editor; a compaction started by an earlier editor of
      // this note may still be running, and the later one must not overtake it.
      if (queryClient.isMutating({ mutationKey: [MUTATIONS.compactContent, moduleId] }) > 0) {
        return;
      }

      const updateId = Math.max(
        ...currentContent.updates.map((update) => update.id),
      );

      // Every receipt below the watermark must be represented in this doc.
      applySavedContent(yDoc, currentContent);
      const newState = Y.encodeStateAsUpdate(yDoc);

      compactionMutation.mutate({
        newState,
        updateId,
        representedUpdates: currentContent.updates,
      });
    }, COMPACTION_IDLE_MS);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    data,
    moduleId,
    yDoc,
    queryClient,
    compactionMutation.isPending,
    compactionMutation.mutate,
  ]);

  // Save acknowledgements must not invalidate every image's context value.
  const filesContext = useMemo(
    () => ({
      moduleId,
      files: filesById,
      saveImage: (file: File, permit?: WritePermit) => uploadFileMutation.mutateAsync({ file, permit }),
      readImage: async (fileId: string) => {
        const contents = await invoke<{ bytes: number[]; file_type: string }>(
          "read_file",
          { moduleId, fileId },
        );
        return new Blob([new Uint8Array(contents.bytes)], {
          type: contents.file_type,
        });
      },
    }),
    [filesById, moduleId, uploadFileMutation.mutateAsync],
  );

  return { yDoc, editorRef, isSuccess, loadError, filesContext, withCardTransfers, insertImages, insertQuote, insertTextQuote };
}
