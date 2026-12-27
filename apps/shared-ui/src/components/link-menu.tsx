import { ToolButton } from "./ui/tool-button";
import { surfaceClass } from "./ui/surface";
import { action, formatKeys } from "@/lib/shortcuts";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu } from "./editor-bubble-menu";
import { TextSelection } from "@tiptap/pm/state";
import { Check, ExternalLink, Pencil, Unlink } from "lucide-react";
import {
  isLinkEditorOpen,
  LINK_MENU_KEY,
  normalizeHref,
  openLink,
} from "@/lib/link-editor";

// The URL field opened with ⌘L or the bubble menu, and, with the caret in a
// link, a strip to open, edit or remove it.
export function LinkMenu({ editor, relativeLinks = false }: { editor: Editor | null; relativeLinks?: boolean }) {
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor || editor.isDestroyed) return null;
      const { from, to } = editor.state.selection;
      return {
        editing: isLinkEditorOpen(editor.state),
        href: (editor.getAttributes("link").href as string | undefined) ?? null,
        // Remounts the field for each opening, so it starts from the link.
        key: `${from}:${to}`,
      };
    },
  });

  // The menu is shown before its content renders; place it for the content.
  const editing = state?.editing;
  const href = state?.href;
  useEffect(() => {
    if (!editor || editor.isDestroyed || (!editing && !href)) return;
    editor.view.dispatch(editor.state.tr.setMeta(LINK_MENU_KEY, "updatePosition"));
  }, [editor, editing, href]);

  if (!editor || editor.isDestroyed || !state) return null;

  const close = () => {
    // Focus brings back the selection's bubble menu, if it has one.
    editor.chain().closeLinkEditor().focus().run();
  };
  const hide = () => {
    editor
      .chain()
      .closeLinkEditor()
      .command(({ tr }) => {
        tr.setMeta(LINK_MENU_KEY, "hide");
        return true;
      })
      .run();
  };

  const apply = (input: string) => {
    const value = input.trim();
    const relative = /^(?:[.#?]|\/(?!\/))|\.(?:md|markdown)(?:[?#]|$)/i.test(value);
    const href = relativeLinks && relative ? value : normalizeHref(value);
    const chain = editor.chain().focus().closeLinkEditor();
    if (!href) {
      chain.extendMarkRange("link").unsetLink();
    } else if (editor.state.selection.empty && !state.href) {
      chain.insertContent({
        type: "text",
        text: input.trim(),
        marks: [{ type: "link", attrs: { href } }],
      });
    } else {
      chain.extendMarkRange("link").setLink({ href });
    }
    // The caret goes after the link, and what is typed next is not linked.
    chain
      .command(({ tr }) => {
        tr.setSelection(TextSelection.create(tr.doc, tr.selection.to));
        return true;
      })
      .unsetMark("link")
      .run();
  };

  const remove = () =>
    editor.chain().focus().closeLinkEditor().extendMarkRange("link").unsetLink().run();

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={LINK_MENU_KEY}
      updateDelay={0}
      options={{
        placement: "bottom", offset: 8, flip: true, shift: { padding: 8 },
        scrollTarget: editor.view.dom.closest<HTMLElement>(".app-scroll-container") ?? window,
        size: { padding: 8, apply({ availableWidth, elements }) {
          elements.floating.style.maxWidth = `${Math.max(0, availableWidth)}px`;
        } },
      }}
      shouldShow={({ editor, view, state }) => {
        if (!editor.isEditable) return false;
        if (isLinkEditorOpen(state)) return true;
        return view.hasFocus() && state.selection.empty && editor.isActive("link");
      }}
      className={`${surfaceClass} z-40 flex max-w-[calc(100vw-1rem)] items-center gap-0.5 p-1 [&>*]:min-w-0`}
    >
      {state.editing ? (
        <LinkField
          key={state.key}
          initial={state.href ?? ""}
          canRemove={!!state.href}
          onApply={apply}
          onRemove={remove}
          onCancel={close}
          onLeave={hide}
        />
      ) : (
        state.href && (
          // Buttons keep the editor's caret where it is.
          <LinkPreview href={state.href} onEdit={() => editor.commands.openLinkEditor()} onRemove={remove} />
        )
      )}
    </BubbleMenu>
  );
}

export function LinkField({
  initial,
  canRemove,
  onApply,
  onRemove,
  onCancel,
  onLeave,
}: {
  initial: string;
  canRemove: boolean;
  onApply: (href: string) => void;
  onRemove: () => void;
  onCancel: () => void;
  onLeave: () => void;
}) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  return (
    <form
      ref={form}
      className="flex items-center gap-0.5"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        onApply(value);
      }}
      // Focus leaving the menu for anywhere but the editor closes it.
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && form.current?.contains(next)) return;
        if (next instanceof Element && next.closest(".ProseMirror")) return;
        onLeave();
      }}
    >
      <input
        ref={input}
        aria-label="Link URL"
        className="h-7 w-60 min-w-0 pointer-coarse:h-11 pointer-coarse:text-base rounded-md bg-muted px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
        placeholder="Paste or type a link"
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => setValue(event.target.value)}
      />
      <IconButton label="Apply link" hint="Enter" type="submit">
        <Check />
      </IconButton>
      {canRemove && (
        <IconButton label="Remove link" onClick={onRemove}>
          <Unlink />
        </IconButton>
      )}
    </form>
  );
}

function IconButton({
  label,
  hint,
  type = "button",
  onClick,
  children,
}: {
  label: string;
  hint?: string;
  type?: "button" | "submit";
  onClick?: () => void;
  children: ReactNode;
}) {
  return (<ToolButton className="pointer-coarse:size-11" label={label} hint={hint} type={type} onClick={onClick}>{children}</ToolButton>);
}

export function LinkPreview({ href, onEdit, onRemove, onOpen = openLink }: { href: string; onEdit: () => void; onRemove: () => void; onOpen?: (href: string) => void }) {
  return <div className="flex items-center gap-0.5" onMouseDown={event => event.preventDefault()}>
    <span title={href} className="min-w-0 max-w-60 truncate px-1.5 text-xs text-muted-foreground">{href}</span>
    <IconButton label="Open link" hint={formatKeys(action("link.open").keys)} onClick={() => onOpen(href)}><ExternalLink /></IconButton>
    <IconButton label="Edit link" hint={formatKeys(action("link.edit").keys)} onClick={onEdit}><Pencil /></IconButton>
    <IconButton label="Remove link" onClick={onRemove}><Unlink /></IconButton>
  </div>;
}
