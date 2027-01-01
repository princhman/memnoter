import { listClipboardText } from "@/lib/list-clipboard";
import { MentionView, MentionSuggest, MentionNavigation, MentionedIn } from "./mentions";
import { MermaidView } from "@/lib/editor-schema/mermaid-view";
import { useEditorHost } from "@/lib/editor-host-context";
import { IS_IPAD } from "@/lib/platform";
import { CardNavigationGuard } from "./card-navigation-guard";
import { MathBlockView } from "@/lib/editor-schema/math-block-view";
import { useNoteDocument } from "@/lib/note-document";
import { PdfTextQuote } from "./pdf-text-quote";
import { SavedImage as ImageWithView, InlineImage as InlineImageWithView } from "./saved-image";
import { InlineMathView } from "./inline-math-view";
import { registerCommand } from "@/lib/commands";
import { noteInsertCommands } from "./note-shortcuts";
import { SlashCommand } from "./slash-menu";
import { LatexSuggest } from "./latex-menu";

import { useModules } from "@/lib/modules";
import { traceScroll } from "@/editor-host/scroll";
import { headingNumberingKey } from "@/lib/heading-numbering";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import { suppressesTextInput } from "@/lib/editor-input";
import { useEditor, useEditorState, EditorContent } from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { capabilities, isTauri } from "@/lib/backend";
import { useSelector } from "@tanstack/react-store";
import { sectionFocusKey } from "@/lib/section-focus";
import { NoteContentsPage } from "./note-contents-page";
import { ContentsToggle } from "./contents-toggle";
import { openMacDrawing } from "@/lib/mac-drawing";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { redo as yRedo, undo as yUndo } from "@tiptap/y-tiptap";
import { useNativeHistory } from "@/lib/native-history";
import { HeadingActionOverlay } from "@/components/heading-action-overlay";
import { TextBubbleMenu } from "@/components/text-bubble-menu";
import { ClozeContextDialog, requestClozeContext } from "@/components/cloze-context-dialog";
import { LinkMenu } from "@/components/link-menu";
import { useActiveEditor } from "@/lib/active-editor-context";
import { startClip } from "@/lib/audio-clip";
import { canRecordLectures } from "@/lib/lecture";
import { usePersistedView } from "@/lib/view-persistence";
import { useSearchIndexing } from "@/lib/search-index";
import { FilesContext } from "@/components/saved-image";
import { deferInitialBinding, startInitialBinding, isSchemaReadOnly } from "@/lib/guarded-collaboration";
import { NEWER_VERSION_MESSAGE } from "@/lib/schema-compatibility";
import type * as Y from "yjs";
import type { ReactNode } from "react";
import type { WithCardTransfers } from "@/lib/cloze-clipboard";
import type { InsertCommandOptions } from "./insert-menu";
import { noteExtensions, type ImageTransfer } from "@/lib/editor-schema";
import { appStore, moduleNavigationPreference, opensAsContents } from "@/lib/store";

import { useCardSchedules, useCardSync } from "@/lib/card-sync";
import { editFromCardDot } from "@/lib/card-dot-actions";
import { requestSectionReview } from "@/lib/review-resume";
import { useCardReveal } from "@/lib/card-reveal";
import {
  TableOfContents,
  createTocStore,
} from "@/components/table-of-contents";


type TipTapProps = {
  moduleId: string;
  beside?: boolean;
  sidebarSectionsEnabled?: () => boolean;
};

const Tiptap = ({ moduleId, beside = false, sidebarSectionsEnabled = () => moduleNavigationPreference(appStore.state, moduleId, "sidebarSections") }: TipTapProps) => {
  const host = useEditorHost();
  const mentionsEnabled = !host.isNative || (IS_IPAD && !beside);
  const element = useRef<HTMLDivElement>(null);
  const { data: modules } = useModules();
  const numbered = modules?.find(module => module.id === moduleId)?.heading_numbering ?? false;
  const { yDoc, editorRef, isSuccess, loadError, filesContext, withCardTransfers, insertImages, insertQuote, insertTextQuote } = useNoteDocument(moduleId);
  const tocStore = useMemo(() => createTocStore(), [yDoc]);

  const { activeEditor, setActiveEditor } = useActiveEditor();
  const [drawingError, setDrawingError] = useState<string | null>(null);
  const launchDrawing = useCallback(async (current: Editor, target?: { imageId: string; sourceId: string | null }) => {
    try { await openMacDrawing(current, moduleId, target); }
    catch (error) { setDrawingError(error instanceof Error ? error.message : String(error)); }
  }, [moduleId]);

  const insertOptions = useMemo<InsertCommandOptions>(() => ({
    insertImages,
    insertAudio: (editor, files, position) => { void insertImages(editor, files, position, undefined, true); },
    recordAudio: canRecordLectures() ? () => { void startClip(moduleId); } : undefined,
    insertDrawing: (current: Editor) => { void launchDrawing(current); },
    notesShortcuts: true,
    sectionNumbering: true,
    reviewSection: host.isNative ? undefined : (section, heading) => requestSectionReview(moduleId, section, heading),
  }), [insertImages, launchDrawing, host.isNative, moduleId]);

  const editor = useNoteEditor({
    yDoc, element, isSuccess, beside, sidebarSectionsEnabled, withCardTransfers, tocStore, insertOptions, insertImages,
    mentionModuleId: mentionsEnabled ? moduleId : undefined,
  });

  const newerVersion = useEditorState({ editor, selector: ({ editor }) => isSchemaReadOnly(editor) }) ?? false;

  useLayoutEffect(() => {
    if (editor && headingNumberingKey.getState(editor.state) !== numbered) {
      editor.view.dispatch(editor.state.tr.setMeta(headingNumberingKey, numbered));
    }
  }, [editor, numbered]);

  useLayoutEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  usePersistedView(editor, moduleId, isSuccess, beside);
  // After saving the view, release focus before EditorContent tears down
  // its node views. Otherwise ProseMirror reselects the outgoing document.
  useLayoutEffect(() => () => {
    if (!host.isNative && editor && !editor.isDestroyed && editor.view.hasFocus()) {
      editor.view.dom.blur();
    }
  }, [editor, host.isNative]);
  // Closing, TipTap redraws the outgoing note without its node views before it
  // destroys it. Hidden, that redraw costs no layout of the whole document.
  // Declared after the view is saved, which needs the note laid out.
  useLayoutEffect(() => {
    const note = element.current;
    if (!note) return;
    note.style.display = "";
    return () => { note.style.display = "none"; };
  }, []);
  useSearchIndexing(editor, moduleId, isSuccess && !newerVersion);

  useCardSync(editor, moduleId, isSuccess && !newerVersion);
  useCardSchedules(editor, moduleId, isSuccess, editFromCardDot);
  useCardReveal(editor, moduleId, isSuccess);

  const latestInsert = useRef(insertImages);
  useLayoutEffect(() => { latestInsert.current = insertImages; });
  const insertAudio = useCallback((current: Editor, files: File[], position: number) =>
    latestInsert.current(current, files, position, undefined, true), []);

  // pass editor into the context
  useEffect(() => {
    if (!editor) return;

    setActiveEditor({ moduleId, editor, isReady: isSuccess, loadError, insertQuote, insertTextQuote, insertAudio });

    return () => {
      setActiveEditor((current) =>
        current?.editor === editor ? null : current,
      );
    };
  }, [editor, moduleId, isSuccess, loadError, setActiveEditor, insertQuote, insertTextQuote, insertAudio]);

  // Extension callbacks survive navigation. Capture only the comparison so
  // opening another note cannot link its editor back to the previous one.
  const isActive = activeEditor?.editor === editor;
  useEffect(() => {
    if (!editor || !isActive || !isSuccess || newerVersion || host.isNative) return;
    const unregister = noteInsertCommands(editor, insertOptions)
      .filter(command => command.id !== "block.drawing" || capabilities.drawing)
      .map(command => registerCommand({ ...command, run: () => { command.run(); } }));
    return () => unregister.forEach(remove => remove());
  }, [isActive, editor, host.isNative, insertOptions, isSuccess, newerVersion]);

  const drawingFilesContext = useMemo(() => ({ ...filesContext, ...(capabilities.drawing && editor ? {
    editDrawing: (imageId: string, sourceId: string | null) => { void launchDrawing(editor, { imageId, sourceId }); },
  } : {}) }), [filesContext, editor, launchDrawing]);

  // Labs: the whole-note view is a table of contents; a section opens on its own.
  const contentsLab = useSelector(appStore, state => isTauri() && !host.isNative && !beside && opensAsContents(state, moduleId));
  const wholeNote = useEditorState({ editor, selector: ({ editor }) => !!editor && sectionFocusKey.getState(editor.state) == null }) ?? false;
  const showContents = contentsLab && wholeNote && isSuccess && !newerVersion && !!editor;
  const contentsToggle = useSelector(appStore, state => isTauri() && !host.isNative && !beside && state.openNotesAsOutline) &&
    wholeNote && isSuccess && !newerVersion && !!editor;

  return (
    <FilesContext.Provider value={drawingFilesContext}>
      <div ref={element} className="contents">
      <Dialog open={drawingError !== null} onOpenChange={open => { if (!open) setDrawingError(null); }}>
        <DialogContent><DialogTitle>Drawing</DialogTitle><p>{drawingError}</p></DialogContent>
      </Dialog>
      {contentsToggle && <ContentsToggle moduleId={moduleId} contents={showContents} />}
      {!host.isNative && <><CardNavigationGuard editor={editor} ready={isSuccess} /><MentionNavigation editor={editor} moduleId={moduleId} ready={isSuccess} /></>}
      {newerVersion && <div role="status" className="sticky top-0 z-10 bg-background p-3 text-sm">{NEWER_VERSION_MESSAGE}</div>}
      <div hidden={newerVersion}>
      {host.isNative ? <>
        <EditorContent editor={editor} />
      </> : <>
      <MentionedIn target={{ kind: "module", id: moduleId, nodeId: null, locator: null }} />
      <DesktopNoteEditor editor={editor} tocStore={tocStore} outlineKey={moduleId} numbered={numbered} hideOutline={showContents}
        wrapContent={content => <>
          {showContents && <NoteContentsPage editor={editor} moduleId={moduleId} numbered={numbered} />}
          <div hidden={showContents} className={showContents ? undefined : "contents"}><HeadingActionOverlay editor={editor} moduleId={moduleId}>{content}</HeadingActionOverlay></div>
        </>} />
      </>}
      </div>
      </div>
    </FilesContext.Provider>
  );
};

export function useNoteEditor({
  yDoc, element, isSuccess, beside = false, sidebarSectionsEnabled, withCardTransfers, tocStore,
  insertOptions, insertImages, mentionModuleId, markdown = false, onChange,
}: {
  yDoc: Y.Doc;
  element: { current: HTMLDivElement | null };
  isSuccess: boolean;
  beside?: boolean;
  sidebarSectionsEnabled?: () => boolean;
  withCardTransfers?: WithCardTransfers;
  tocStore: ReturnType<typeof createTocStore>;
  insertOptions: InsertCommandOptions;
  insertImages: (editor: Editor, files: File[], position: number, transfer?: ImageTransfer) => void;
  mentionModuleId?: string;
  markdown?: boolean;
  onChange?: (editor: Editor) => void;
}) {
  const host = useEditorHost();
  // The editor keeps the options from its first render. Publish the outline to
  // the store this component renders now, and only from the editor it shows:
  // an editor from a discarded render can publish an empty outline later.
  const outline = useRef(tocStore);
  outline.current = tocStore;
  const shown = useRef<Editor | null>(null);
  const editor = useEditor(
    {
      editable: isSuccess,
      // A prepared document already has content. Rendering it before
      // EditorContent installs React node views builds the whole tree twice.
      onBeforeCreate: ({ editor }) => {
        if (yDoc.getXmlFragment("default").length) deferInitialBinding(editor);
      },
      shouldRerenderOnTransaction: false,
      extensions: noteExtensions({
        document: yDoc,
        markdown,
        sidebarSectionsEnabled,
        withCardTransfers,
        // The picker is only mounted in the desktop editor.
        onEditContext: host.isNative ? undefined : requestClozeContext,
        scrollContainer: () => element.current ? host.scrollContainer(element.current) : null,
        ui: {
          ...(mentionModuleId ? { mention: MentionView } : {}),
          pdfTextQuote: PdfTextQuote,
          savedImage: ImageWithView,
          inlineImage: InlineImageWithView,
          inlineMath: InlineMathView,
          mathBlock: MathBlockView,
          mermaidView: MermaidView,
          menus: [...(mentionModuleId ? [MentionSuggest.configure({ moduleId: mentionModuleId })] : []), SlashCommand.configure(insertOptions), LatexSuggest],
        },
        insertImages: (currentEditor, files, position, transfer) => {
          void insertImages(currentEditor, files, position, transfer);
        },
        onTocUpdate: (content, from) => {
          if (!shown.current || from === shown.current) outline.current.setState(() => content);
        },
      }),
      editorProps: {
        clipboardTextSerializer: (slice, view) => listClipboardText(view.state, slice),
        handleClick: (view, pos, event) => {
          if (!beside || !view.editable || event.target !== view.dom ||
              event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
              pos !== view.state.doc.content.size) return false;

          // A click in the trailing padding can leave the native caret ahead
          // of ProseMirror's selection. End at that caret fires no selectionchange.
          view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)).setMeta("pointer", true));
          view.focus();
          return true;
        },
        handleScrollToSelection: (view) => {
          if (host.isNative && !beside) { traceScroll("prosemirror.scrollIntoView.suppressed"); return true; }
          if (!view.state.selection.empty) return false;
          const container = host.scrollContainer(view.dom);
          if (!container) return false;

          const caret = view.coordsAtPos(view.state.selection.head);
          const bounds = container.getBoundingClientRect();
          const top = bounds.top + container.clientTop;
          const left = bounds.left + container.clientLeft;
          // Skip ProseMirror's ancestor-scrolling routine when the caret is
          // already visible. Keep its normal reveal behavior outside the viewport.
          return (
            caret.top >= top &&
            caret.bottom <= top + container.clientHeight &&
            caret.left >= left &&
            caret.right <= left + container.clientWidth
          );
        },
        // Apply before NodeView focus calls; only text carets request a keyboard.
        attributes: ({ selection }) => ({
          ...(host.isNative ? {
            ...(suppressesTextInput(selection)
              ? { inputmode: "none" } : {}),
          } : {}),
          class: "tiptap",
          autocapitalize: "off",
          // macOS WebKit also applies capitalisation through text correction.
          autocorrect: "off",
        }),
      },
      onUpdate: ({ editor }) => onChange?.(editor),
      onTransaction: ({ editor, transaction }) => {
        const before = editor.state.selection.$from.nodeBefore;
        if (
          !transaction.docChanged ||
          !editor.state.selection.empty ||
          // WebKit can also leave the caret behind after inserted tabs.
          !(before?.type.name === "hardBreak" || before?.text?.endsWith("\t")) ||
          editor.view.composing ||
          !editor.view.hasFocus()
        ) {
          return;
        }

        const selection = editor.view.dom.ownerDocument.getSelection();
        if (!selection?.isCollapsed || selection.rangeCount !== 1) return;

        const range = selection.getRangeAt(0);
        if (!editor.view.dom.contains(range.startContainer)) return;

        // WebKit can draw the caret at its old position after a hard break.
        // Reapply the already-updated DOM selection without changing content.
        // https://github.com/ProseMirror/prosemirror/issues/1092
        const restoredRange = range.cloneRange();
        selection.removeAllRanges();
        selection.addRange(restoredRange);
      },
    },
    [yDoc],
  );

  useLayoutEffect(() => {
    shown.current = editor;
    if (!editor) return;
    outline.current.setState(() => editor.storage.tableOfContents?.content ?? []);
    startInitialBinding(editor);
  }, [editor]);

  useLayoutEffect(() => watchWriteAdmission(blocked => {
    const editable = isSuccess && !blocked;
    if (editor && !editor.isDestroyed && editor.options.editable !== editable) editor.setEditable(editable, false);
  }), [editor, isSuccess]);

  useNativeHistory({
    enabled: () => !!editor?.isEditable && document.activeElement === editor.view.dom,
    undo: () => editor && yUndo(editor.state),
    redo: () => editor && yRedo(editor.state),
  }, editor);

  return editor;
}

export function DesktopNoteEditor({ editor, tocStore, outlineKey, numbered, markdown, wrapContent, hideOutline }: {
  hideOutline?: boolean;
  editor: Editor | null;
  tocStore: ReturnType<typeof createTocStore>;
  outlineKey: string;
  numbered?: boolean;
  markdown?: boolean;
  wrapContent?: (content: ReactNode) => ReactNode;
}) {
  // An empty note says how to start; see `.note-start-hint`.
  const content = <EditorContent editor={editor} className={markdown ? "relative" : "note-start-hint relative"} />;
  return <>
    {wrapContent ? wrapContent(content) : content}
    <TextBubbleMenu editor={editor} notesShortcuts flashcards={!markdown} />
    <LinkMenu editor={editor} relativeLinks={markdown} />
    {!markdown && <ClozeContextDialog editor={editor} />}
    {!hideOutline && <TableOfContents moduleId={outlineKey} editor={editor} store={tocStore} numbered={numbered} sectionFocus={!markdown} />}
  </>;
}

export default Tiptap;
