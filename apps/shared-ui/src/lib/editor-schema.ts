import { Mention } from "./mention";
import { BlockEnter, codeFence } from "./block-enter";
import { LiteralDollar } from "./literal-dollar";
import { MarkdownPaste } from "./markdown-paste-plugin";
import { getSchema, textblockTypeInputRule, type Editor, type AnyExtension, type Node } from "@tiptap/core";
import { CodeSpacing } from "@/lib/code-spacing";
import { TabSpacing } from "@/lib/tab-spacing";
import { HeadingNumbering, NumberedSections } from "@/lib/heading-numbering";
import { ImageMoveHistory } from "@/lib/image-move-history";
import { NoteHighlight } from "@/lib/highlight";
import { NoteTables } from "@/lib/note-tables";
import StarterKit from "@tiptap/starter-kit";
import * as Y from "yjs";
import { GuardedCollaboration } from "./guarded-collaboration";
import { hasUnknownContent } from "./schema-compatibility";
import { MediaFiles } from "./editor-schema/media-files";
import {
  TableOfContents,
  getHeadlineLevel,
  type TableOfContentData,
} from "@tiptap/extension-table-of-contents";
import { HeadingHieararchy } from "@/lib/heading-hierarchy";
import { LinkEditor } from "@/lib/link-editor";
import { SectionFocus } from "@/lib/section-focus";
import { Sections } from "@/lib/sections";
import { HeadingFold } from "@/lib/heading-fold";
import { SavedImage, InlineImage } from "./editor-schema/images";
import { FindHighlights } from "@/lib/find-highlights";
import { InlineMath } from "@/lib/inline-math";
import { MathBlock } from "@/lib/math-block";
import { Arrows } from "@/lib/arrows";
import { MoveLines } from "@/lib/move-lines";
import { TextSelectionHighlight } from "@/lib/text-selection";
import { ItalicCaret } from "@/lib/italic-caret";
import { PdfTextQuote } from "./editor-schema/pdf-text-quotes";
import type { WithCardTransfers } from "./cloze-clipboard";
import { Flashcards } from "@/lib/flashcards";
import { MarkdownClipboardImages, MarkdownLiteral, MarkdownSource, markdownListItem } from "./markdown-editor-schema";
import { FoldableBlock } from "@/lib/foldable-block";
import { BulletStyles } from "@/lib/bullet-style";

// The note rail tracks the reading position itself. TipTap's default tracker
// measures every heading on each edit and scroll, then dispatches another
// transaction. Keep its schema and ID repair plugin, and publish just the outline.
function publishOutline(editor: Editor, onUpdate: NonNullable<NoteExtensionOptions["onTocUpdate"]>) {
  if (editor.isDestroyed) return;
  const items: TableOfContentData = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "heading" || !node.textContent) return;
    items.push({
      id: node.attrs["data-toc-id"], node, pos, editor, textContent: node.textContent,
      dom: editor.view.domAtPos(pos + 1).node as HTMLHeadingElement,
      originalLevel: node.attrs.level, level: getHeadlineLevel({ node, pos }, items),
      itemIndex: items.length + 1, isActive: false, isScrolledOver: false,
    });
  });
  editor.storage.tableOfContents.content = items;
  editor.storage.tableOfContents.anchors = items.map(item => item.dom);
  onUpdate(items, editor);
}

export type ImageTransfer = "paste" | "drop";

type NoteExtensionOptions = {
  reduced?: boolean;
  markdown?: boolean;
  document: Y.Doc;
  fragment?: Y.XmlFragment;
  ui?: { mention?: typeof Mention; pdfTextQuote?: typeof PdfTextQuote; mermaidView?: AnyExtension; inlineMath?: AnyExtension; mathBlock?: AnyExtension; savedImage?: typeof SavedImage; inlineImage?: typeof InlineImage; menus?: AnyExtension[] };
  insertImages?: (editor: Editor, files: File[], position: number, transfer?: ImageTransfer) => void;
  scrollContainer?: () => HTMLElement | null;
  onTocUpdate?: (content: TableOfContentData, editor?: Editor) => void;
  onFirstRender?: () => void;
  sidebarSectionsEnabled?: () => boolean;
  withCardTransfers?: WithCardTransfers;
  onEditContext?: (editor: Editor, cardId: string) => void;
};

// Every editor of a note's Yjs document must share these: an editor whose
// schema lacks a node or attribute would delete it from the document.
export function noteExtensions({
  document,
  reduced = false,
  markdown = false,
  fragment,
  ui = {},
  insertImages = () => {},
  scrollContainer,
  onTocUpdate,
  onFirstRender,
  sidebarSectionsEnabled = () => false,
  withCardTransfers,
  onEditContext,
}: NoteExtensionOptions) {
  return [
    StarterKit.extend({
      addExtensions() {
        return (this.parent?.() ?? []).map(extension => {
          if (markdown && extension.name === "listItem") return markdownListItem(extension as Node);
          if (reduced && extension.name === "heading") {
            return extension.extend({ addKeyboardShortcuts: () => ({}), addInputRules: () => [] });
          }
          if (extension.name !== "codeBlock") return extension;
          return extension.extend({
            addInputRules() {
              return [
                textblockTypeInputRule({
                  find: codeFence,
                  type: this.editor.schema.nodes.codeBlock,
                  getAttributes: match => ({ language: match[1]?.toLowerCase() ?? null }),
                }),
                ...(this.parent?.() ?? []),
              ];
            },
          });
        });
      },
    }).configure({
      undoRedo: false,
      // Links open in the browser on ⌘-click, through LinkEditor.
      link: { openOnClick: false },
    }),
    ...(ui.mermaidView ? [ui.mermaidView] : []),
    ...(markdown ? [MarkdownSource, MarkdownLiteral, MarkdownClipboardImages] : [ui.mention ?? Mention]),
    // A Markdown file has nowhere to keep a list's style.
    ...(markdown ? [] : [BulletStyles]),
    NoteHighlight,
    ...NoteTables.map(extension => markdown && (extension.name === "tableCell" || extension.name === "tableHeader")
      ? extension.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            markdownAlign: {
              default: null,
              renderHTML: (attrs: Record<string, unknown>) => ["left", "center", "right"].includes(String(attrs.markdownAlign))
                ? { style: `text-align: ${attrs.markdownAlign}` } : {},
            },
          };
        },
      }) : extension),
    markdown ? MarkdownPaste.configure({ file: true }) : MarkdownPaste,
    LiteralDollar,
    TabSpacing,
    CodeSpacing,
    BlockEnter,
    ImageMoveHistory,
    LinkEditor,
    Arrows,
    MoveLines,
    ItalicCaret,
    TextSelectionHighlight,
    ui.inlineMath ?? InlineMath,
    ui.mathBlock ?? MathBlock,
    ...(markdown ? [] : [reduced ? Flashcards.extend({ addCommands: () => ({}), addKeyboardShortcuts: () => ({}), addProseMirrorPlugins: () => [] }) : Flashcards.configure({ withCardTransfers, onEditContext })]),
    ...(markdown ? [] : [ui.pdfTextQuote ?? PdfTextQuote]),
    ...FoldableBlock.map(extension => markdown && extension.name === "detailsContent" ? extension.extend({
      content: "block+",
    }) : extension),
    ...(reduced ? [HeadingFold.extend({ addKeyboardShortcuts: () => ({}), addProseMirrorPlugins: () => [] })] : [
      ...(markdown ? [] : [HeadingHieararchy, SectionFocus, Sections.configure({ sidebarSectionsEnabled })]),
      HeadingFold,
      HeadingNumbering,
    ]),
    // Only notes have the switch, so nothing else may take it from a paste.
    ...(markdown || reduced ? [] : [NumberedSections]),
    ...(ui.menus ?? []),
    (reduced ? TableOfContents.extend({
      // Keep the persisted heading attributes without note navigation effects.
      onCreate() {}, onTransaction() {}, onDestroy() {}, addProseMirrorPlugins: () => [],
    }) : onTocUpdate ? TableOfContents.extend({
      onCreate() { publishOutline(this.editor, onTocUpdate); },
      onTransaction({ transaction }) {
        if (transaction.docChanged) publishOutline(this.editor, onTocUpdate);
      },
      onDestroy() {},
    }) : TableOfContents).configure({
      scrollParent: () => scrollContainer?.() ?? window,
      onUpdate: onTocUpdate && (content => onTocUpdate(content)),
    }),
    FindHighlights.configure({
      searchDebounceMs: 100,
      injectCSS: false,
    }),
    GuardedCollaboration.configure({ document, fragment, onFirstRender, projectSections: !markdown }),
    (ui.savedImage ?? SavedImage).configure({
      inline: false,
      allowBase64: markdown,
      HTMLAttributes: {
        class: "note-image",
      },
    }),
    (ui.inlineImage ?? InlineImage).configure({
      allowBase64: markdown,
      HTMLAttributes: {
        class: "note-image",
      },
    }),
    MediaFiles.configure({ insert: insertImages }),
  ];
}

// Hidden consumers need the same persisted schema without mounting an editor.
let persistedSchema: ReturnType<typeof getSchema> | undefined;
export function noteSchema() {
  if (!persistedSchema) {
    const empty = new Y.Doc();
    try { persistedSchema = getSchema(noteExtensions({ document: empty })); }
    finally { empty.destroy(); }
  }
  return persistedSchema;
}

export function isNoteFromNewerVersion(doc: Y.Doc) {
  return hasUnknownContent(doc.getXmlFragment("default"), noteSchema());
}
