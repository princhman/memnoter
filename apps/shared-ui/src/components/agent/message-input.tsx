// The message box: text with the same @ mentions as a note.
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Extension } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useSelector } from "@tanstack/react-store";
import { InlineMentionView, MentionSuggest, useCatalog } from "@/components/mentions";
import { docParts, type Part } from "@/lib/agent/mention-parts";
import { chat } from "@/lib/agent/chat";
import { mentionLabel } from "@/lib/mention-index";

export type MessageInputHandle = { focus: () => void; parts: () => Part[]; clear: () => void };

export function MessageInput({ ref, moduleId, onSubmit, onEmpty }: { ref: Ref<MessageInputHandle>; moduleId?: string; onSubmit: () => void; onEmpty: (empty: boolean) => void }) {
  const catalog = useCatalog();
  const draft = useSelector(chat, state => state.draft);
  const current = useRef({ onSubmit, moduleId });
  current.current = { onSubmit, moduleId };
  const [extensions] = useState(() => [
    StarterKit.configure({
      blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false, dropcursor: false, gapcursor: false, heading: false,
      horizontalRule: false, italic: false, link: false, listItem: false, listKeymap: false, orderedList: false, strike: false, trailingNode: false, underline: false,
    }),
    InlineMentionView,
    MentionSuggest.configure({ moduleId: () => current.current.moduleId ?? "" }),
    // Below the suggestion list, which takes Enter while it is open.
    Extension.create({ name: "send", addKeyboardShortcuts: () => ({ Enter: ({ editor }) => {
      if (editor.view.composing) return false;
      current.current.onSubmit();
      return true;
    } }) }),
  ]);
  const editor = useEditor({
    extensions,
    content: draft,
    onUpdate: ({ editor }) => chat.setState(state => ({ ...state, draft: editor.isEmpty ? undefined : editor.getJSON() })),
    editorProps: {
      attributes: { role: "textbox", "aria-label": "Message", "aria-multiline": "true", "data-slot": "input-group-control", class: "message-input max-h-48 overflow-y-auto text-sm whitespace-pre-wrap wrap-break-word outline-none" },
      handleDOMEvents: {
        keyup: (view, event) => { if (event.key === "Tab") view.dom.dataset.tabbed = ""; return false; },
        blur: view => { delete view.dom.dataset.tabbed; return false; },
      },
    },
  });
  // A new chat starts with an empty box.
  useEffect(() => { if (!draft && editor && !editor.isEmpty) editor.commands.clearContent(); }, [draft, editor]);
  const [empty, blank] = useEditorState({ editor, selector: ({ editor }) => !editor ? [true, true]
    : [editor.isEmpty, !docParts(editor.getJSON(), () => "@").length] }) ?? [true, true];
  useEffect(() => { onEmpty(blank); }, [blank]);
  useImperativeHandle(ref, () => ({
    // At once: the editor's own focus command waits a frame and would take focus back from the tabs.
    // After a reload the box can be asked for focus before its editor is on the page.
    focus: () => {
      if (editor?.isInitialized) editor.view.focus();
      else editor?.once("create", () => editor.view.focus());
    },
    parts: () => editor ? docParts(editor.getJSON(), target => mentionLabel(catalog.notes, catalog.files, target, catalog.bankItems) ?? "Reference unavailable") : [],
    clear: () => editor?.commands.clearContent(true),
  }), [editor, catalog]);
  return <div className="relative">
    {empty && <span aria-hidden="true" className="pointer-events-none absolute top-3 left-3 text-sm text-muted-foreground">Ask about your notes</span>}
    <EditorContent editor={editor} />
  </div>;
}
