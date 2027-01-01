// The todo title as typed: plain text with the same @ mentions as a note. A new
// date phrase is coloured where it stands.
import { Extension, type JSONContent } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Document from "@tiptap/extension-document";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { InlineMentionView, mentionMenuOpen, MentionSuggest, useCatalog } from "@/components/mentions";
import { mentionTarget, targetKey } from "@/lib/mention";
import { mentionLabel } from "@/lib/mention-index";
import { isComposingKey } from "@/lib/shortcuts";
import { titleParts, type TodoText } from "@/lib/todo-mentions";
import { cn } from "@/lib/utils";

type Range = { start: number; end: number } | null;

// Chromium types before the space that follows a new mention when the caret is
// held by the paragraph and not by that text, so move it inside.
function settleCaret(field: HTMLElement) {
  const selection = document.getSelection();
  const parent = selection?.anchorNode;
  if (!selection?.isCollapsed || parent?.nodeName !== "P" || !field.contains(parent)) return;
  const before = parent.childNodes[selection.anchorOffset - 1];
  if (before instanceof Text) selection.collapse(before, before.length);
}

const highlightKey = new PluginKey("todo-date-phrase");

function content({ title, mentions }: TodoText): JSONContent {
  const inline = titleParts(title, mentions).map(part => part.mention
    ? { type: "mention", attrs: { target: part.mention.target, mentionId: crypto.randomUUID() } }
    : { type: "text", text: part.text });
  return { type: "doc", content: [{ type: "paragraph", content: inline }] };
}

export function TodoField({ value, highlight, moduleId, multiline = false, className, label, placeholder, fieldRef, onChange, onKeyDown, onBlur, autoFocusAt }: {
  value: TodoText;
  highlight: Range;
  // The module listed first in the @ menu.
  moduleId?: string;
  multiline?: boolean;
  className?: string;
  label: string;
  placeholder?: string;
  fieldRef?: RefObject<HTMLElement | null>;
  onChange: (value: TodoText) => void;
  // Keys the mention menu did not take. True when the key has been dealt with.
  onKeyDown?: (event: KeyboardEvent) => boolean;
  onBlur?: () => void;
  // Takes focus with the caret at this offset in the title.
  autoFocusAt?: number;
}) {
  const catalog = useCatalog();
  // A mention keeps the words it was written with, so a rename since then does
  // not count as an edit.
  const [labels] = useState(() => new Map(value.mentions.map(mention => [targetKey(mention.target), mention.label])));
  const current = useRef({ catalog, highlight, moduleId, onChange, onKeyDown, onBlur });
  current.current = { catalog, highlight, moduleId, onChange, onKeyDown, onBlur };

  const read = (doc: JSONContent): TodoText => {
    const text: TodoText = { title: "", mentions: [] };
    for (const node of doc.content?.[0]?.content ?? []) {
      const target = node.type === "mention" ? mentionTarget(node.attrs?.target) : null;
      if (!target) { text.title += node.text ?? ""; continue; }
      const { notes, files, bankItems } = current.current.catalog;
      const name = labels.get(targetKey(target))
        ?? (mentionLabel(notes, files, target, bankItems) ?? "Reference").replace(/\s+/g, " ").trim();
      labels.set(targetKey(target), name);
      text.title += `@${name}`;
      text.mentions.push({ target, label: name });
    }
    return text;
  };

  const [extensions] = useState(() => [
    StarterKit.configure({
      document: false, blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false, dropcursor: false, gapcursor: false,
      hardBreak: false, heading: false, horizontalRule: false, italic: false, link: false, listItem: false, listKeymap: false,
      orderedList: false, strike: false, trailingNode: false, underline: false,
    }),
    // A title is one line.
    Document.extend({ content: "paragraph" }),
    InlineMentionView,
    MentionSuggest.configure({ moduleId: () => current.current.moduleId ?? "" }),
    // Below the suggestion list, which takes Enter while it is open.
    Extension.create({ name: "todo-keys", priority: 150, addProseMirrorPlugins: () => [new Plugin({
      key: highlightKey,
      props: {
        handleKeyDown: (_view, event) => {
          if (isComposingKey(event)) return false;
          const handled = current.current.onKeyDown?.(event) ?? false;
          if (handled) event.preventDefault();
          return handled;
        },
        decorations: ({ doc }) => {
          const range = current.current.highlight;
          const paragraph = doc.firstChild;
          if (!range || !paragraph) return null;
          // A date is only read from typed words, so it lies within one text node.
          let offset = 0;
          let found: DecorationSet | null = null;
          paragraph.forEach((node, pos) => {
            const length = node.isText ? node.text!.length : read({ content: [{ content: [node.toJSON()] }] }).title.length;
            if (!found && node.isText && range.start >= offset && range.end <= offset + length) {
              const from = 1 + pos + range.start - offset;
              found = DecorationSet.create(doc, [Decoration.inline(from, from + range.end - range.start, { "data-date-phrase": "", class: "text-control-accent" })]);
            }
            offset += length;
          });
          return found;
        },
      },
    })] }),
  ]);

  const editor = useEditor({
    extensions,
    content: content(value),
    onUpdate: ({ editor }) => current.current.onChange(read(editor.getJSON())),
    // A long line keeps its end in view when focus comes back to it.
    onFocus: ({ editor }) => {
      requestAnimationFrame(() => {
        if (editor.isDestroyed || !editor.view.hasFocus() || editor.state.selection.to < editor.state.doc.content.size - 1) return;
        editor.view.dom.scrollLeft = editor.view.dom.scrollWidth;
      });
    },
    // Moving the editor's element blurs it for a moment, as React's remount check
    // does, so act only if focus has really gone once that is over.
    onBlur: ({ editor }) => queueMicrotask(() => {
      if (editor.isDestroyed || !editor.view.dom.isConnected) return;
      if (document.activeElement !== editor.view.dom || !document.hasFocus()) current.current.onBlur?.();
    }),
    editorProps: {
      attributes: {
        role: "textbox", "aria-label": label, ...(placeholder ? { "aria-placeholder": placeholder } : {}), "data-todo-field": "",
        class: cn("todo-field outline-none", multiline && "todo-field-multiline"),
      },
      // At the key, since focus can put the caret back any time before it.
      handleDOMEvents: { keydown: view => { settleCaret(view.dom); return false; } },
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain");
        if (!text || !/[\r\n]/.test(text)) return false;
        view.dispatch(view.state.tr.insertText(text.trim().replace(/\s*[\r\n]+\s*/g, " ")).scrollIntoView());
        return true;
      },
    },
  });

  // Noted before the key reaches the editor, which closes the menu.
  const menuWasOpen = useRef(false);

  // The parent emptied the field, as after adding a todo.
  useEffect(() => { if (!value.title && editor && !editor.isEmpty) editor.commands.clearContent(); }, [value.title, editor]);
  // Decorations are read on a transaction, and the highlight arrives after one.
  useLayoutEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(highlightKey, true));
  }, [highlight?.start, highlight?.end, editor]);
  useLayoutEffect(() => {
    if (!editor || !fieldRef) return;
    fieldRef.current = editor.view.dom;
    return () => { fieldRef.current = null; };
  }, [editor, fieldRef]);
  useLayoutEffect(() => {
    if (!editor || autoFocusAt === undefined) return;
    let offset = autoFocusAt;
    let position = 1;
    editor.state.doc.firstChild?.forEach(node => {
      if (offset <= 0) return;
      const length = node.isText ? node.text!.length : read({ content: [{ content: [node.toJSON()] }] }).title.length;
      position += node.isText ? Math.min(offset, length) : node.nodeSize;
      offset -= length;
    });
    editor.commands.setTextSelection(position);
    editor.view.dom.focus({ preventScroll: true });
  }, [editor]);

  return (
    <div className={cn("relative min-w-0", className)}
      onKeyDownCapture={() => { menuWasOpen.current = !!editor && mentionMenuOpen(editor); }}
      // The mention menu keeps its Escape from closing the dialog around it.
      onKeyDown={event => { if (menuWasOpen.current && event.key === "Escape") event.stopPropagation(); }}>
      {!value.title && placeholder && <span aria-hidden="true" className="pointer-events-none absolute inset-0 truncate text-muted-foreground">{placeholder}</span>}
      <EditorContent editor={editor} />
    </div>
  );
}
