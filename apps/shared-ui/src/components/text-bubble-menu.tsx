import { groupCardActions, insertItemHint } from "./insert-menu";
import { ToolButton } from "./ui/tool-button";
import { surfaceClass } from "./ui/surface";
import { action, formatKeys } from "@/lib/shortcuts";
import { selectionContainsImage } from "../lib/editor-input.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { posToDOMRect, type Command } from "@tiptap/core";
import { BubbleMenu } from "./editor-bubble-menu";
import { CellSelection } from "@tiptap/pm/tables";
import { TableControls } from "@/components/table-controls";
import { TableBubbleActions } from "@/components/table-bubble-actions";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import {
  Bold,
  Highlighter,
  ChevronDown,
  Braces,
  Combine,
  Group,
  Code,
  Italic,
  Link,
  List,
  Radical,
  Sigma,
  Strikethrough,
  Underline,
} from "lucide-react";
import { BulletMarker } from "./bullet-marker";
import { BULLET_STYLES, bulletStyle, canSetBulletStyle, setBulletStyle, type BulletStyle } from "@/lib/bullet-style";
import { HIGHLIGHT_COLORS, highlightColor } from "@/lib/highlight";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "@/components/ui/button";
import { isLinkEditorOpen, TEXT_BUBBLE_MENU_KEY } from "@/lib/link-editor";

// Marks make no sense inside these; the menu stays hidden there. Inline
// math has its own actions on its preview.
const RAW_TEXT_NODES = new Set(["codeBlock", "mathBlock", "inlineMath"]);

const BLOCK_TYPES = [
  { label: "Text", type: "paragraph", attrs: {}, shortcut: "block.text" },
  ...[1, 2, 3, 4, 5, 6].map(level => ({
    label: `Heading ${level}`, type: "heading", attrs: { level }, shortcut: `heading.${level}`,
  })),
];

function setSelectedBlockType(type: string, attrs: Record<string, unknown> = {}): Command {
  return ({ tr, dispatch }) => {
    const { doc, selection } = tr;
    const target = doc.type.schema.nodes[type];
    if (!target || !(selection instanceof TextSelection)) return false;

    const blocks: { pos: number; node: ProseMirrorNode }[] = [];
    let canConvert = true;
    doc.nodesBetween(selection.from, selection.to, (node, pos, parent, index) => {
      if (!node.isTextblock) return true;
      if (RAW_TEXT_NODES.has(node.type.name) || !parent?.canReplaceWith(index, index + 1, target, node.marks)
        || !target.validContent(node.content)) {
        canConvert = false;
        return false;
      }

      blocks.push({ pos, node });
      return false;
    });

    if (!canConvert || blocks.length === 0) return false;
    if (dispatch) {
      for (const { pos, node } of blocks) {
        // NodeType.create keeps the attributes declared by the target schema.
        const markup = target.create({ ...node.attrs, ...attrs }, null, node.marks);
        if (!node.sameMarkup(markup)) tr.setNodeMarkup(pos, target, markup.attrs);
      }
    }
    return true;
  };
}

const IDLE_STATE = {
  blockType: "", availableBlockTypes: [] as string[],
  groupActions: [] as string[], cells: false, inTable: false, inlineMath: false, highlight: false,
  highlightColor: undefined as ReturnType<typeof highlightColor> | undefined,
  bold: false, italic: false, underline: false, strike: false, code: false, link: false,
  bulletList: false, canToggleBullets: false, canSetBulletStyle: false, bulletStyle: "" as BulletStyle | "",
  canMathBlock: false, canMakeCard: false, canJoinClozes: false, canMakeClozeNote: false, inCloze: false, inMathBlock: false,
};

export function TextBubbleMenu({ editor, flashcards = true, compact = false, notesShortcuts = false }: {
  editor: Editor | null;
  flashcards?: boolean;
  compact?: boolean;
  notesShortcuts?: boolean;
}) {
  const pickerOpen = useRef(false);
  const menu = useRef<HTMLDivElement>(null);
  const blockTypeTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const focusToolbar = (event: KeyboardEvent) => {
      if (!event.altKey || event.key !== "F10") return;
      // Cells and formulas have their own toolbar without a block picker.
      const trigger = blockTypeTrigger.current ?? Array.from(menu.current?.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled, [aria-disabled="true"])',
      ) ?? []).find(button => button.checkVisibility({ visibilityProperty: true }));
      if (trigger?.checkVisibility({ visibilityProperty: true })) {
        event.preventDefault();
        trigger.focus({ preventScroll: true });
      }
    };
    dom.addEventListener("keydown", focusToolbar);
    return () => dom.removeEventListener("keydown", focusToolbar);
  }, [editor]);
  const [menuContainer] = useState(() => document.createElement("div"));
  useEffect(() => {
    // TipTap uses the menu parent's containment to decide whether focus left it.
    const parent = editor?.view.dom.parentElement;
    if (!parent) return;
    if (!parent.classList.contains("relative") && getComputedStyle(parent).position === "static") parent.style.position = "relative";
    parent.appendChild(menuContainer);
    return () => menuContainer.remove();
  }, [editor, menuContainer]);
  const anchor = useRef<{ hidden: boolean } | null>(null);

  useEffect(() => {
    if (!editor) return;
    anchor.current = null;
    // Capture also sees scrolls in the desktop note pane and nested editors.
    const update = () => {
      if (!editor.isDestroyed && menu.current?.isConnected) {
        const rect = posToDOMRect(editor.view, editor.state.selection.from, editor.state.selection.to);
        let top = 0, bottom = window.innerHeight;
        for (let parent = editor.view.dom.parentElement; parent; parent = parent.parentElement) {
          if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)) {
            const bounds = parent.getBoundingClientRect();
            top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
          }
        }
        const hidden = rect.bottom <= top || rect.top >= bottom;
        menu.current.style.visibility = hidden ? "hidden" : "visible";
        if (hidden) return;
        // The menu scrolls natively with the text; re-place it only when it
        // must flip: above the selection but cut off at the top, or below it
        // with room above again.
        const box = menu.current.getBoundingClientRect();
        const above = box.bottom <= rect.top;
        if (above ? box.top < top : rect.top - box.height - 8 >= top) {
          editor.view.dispatch(editor.state.tr.setMeta(TEXT_BUBBLE_MENU_KEY, "updatePosition"));
        }
      }
    };
    document.addEventListener("scroll", update, true);
    return () => document.removeEventListener("scroll", update, true);
  }, [editor]);
  // The editor does not re-render on transactions, so track mark state here.
  const active = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor || editor.isDestroyed) return null;
      // Shown only for a cell selection or a non-empty text selection (see
      // shouldShow); a bare caret skips these checks on every transaction.
      if (editor.state.selection.empty && !(editor.state.selection instanceof CellSelection)) return IDLE_STATE;
      const { from, to } = editor.state.selection;
      let inlineMath = false;
      editor.state.doc.nodesBetween(from, to, (node) => {
        if (node.type.name === "inlineMath") inlineMath = true;
        return !inlineMath;
      });
      return {
        groupActions: (flashcards && !compact ? groupCardActions : []).filter(item => item.when?.(editor)).map(item => item.title),
        blockType: BLOCK_TYPES.find(({ type, attrs }) => editor.isActive(type, attrs))?.label ?? "",
        availableBlockTypes: ["paragraph", "heading"].filter(type => editor.can().command(setSelectedBlockType(type))),
        cells: editor.state.selection instanceof CellSelection,
        inTable: editor.isActive("table"),
        inlineMath,
        highlight: editor.isActive("highlight"),
        highlightColor: highlightColor(editor.getAttributes("highlight").color),
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        strike: editor.isActive("strike"),
        code: editor.isActive("code"),
        link: editor.isActive("link"),
        bulletList: editor.isActive("bulletList"),
        canToggleBullets: !compact && editor.can().toggleBulletList(),
        canSetBulletStyle: !compact && canSetBulletStyle(editor),
        bulletStyle: compact ? "" as const : bulletStyle(editor),
        // Only a selection within one textblock converts to a math block.
        canMathBlock: editor.can().toggleMathBlock(),
        canMakeCard: flashcards && editor.can().makeCloze(),
        canJoinClozes: flashcards && editor.can().joinClozes(),
        canMakeClozeNote: flashcards && editor.can().makeClozeNote(),
        inCloze: flashcards && editor.can().removeCloze(),
        inMathBlock: editor.state.selection.$from.sameParent(editor.state.selection.$to) &&
          editor.state.selection.$from.parent.type.name === "mathBlock",
      };
    },
  });

  useEffect(() => {
    if (!editor || !active?.inTable || !menu.current) return;
    let width = 0, height = 0, frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry.contentRect;
      if (rect.width === width && rect.height === height) return;
      width = rect.width;
      height = rect.height;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(TEXT_BUBBLE_MENU_KEY, "updatePosition"));
      });
    });
    observer.observe(menu.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [editor, active?.inTable]);

  if (!editor || !active) return null;

  const clozeButton = (
    <MarkButton
      label={active.inCloze ? "Remove cloze" : "Cloze"}
      hint={formatKeys(action("card.cloze").keys)}
      pressed={active.inCloze}
      disabled={!active.canMakeCard && !active.inCloze}
      onToggle={() =>
        active.inCloze
          ? editor.chain().focus().removeCloze().run()
          : editor.chain().focus().makeCloze().run()
      }
    >
      <Braces />
    </MarkButton>
  );

  return (
    <>
    {!compact && <TableControls editor={editor} notesShortcuts={notesShortcuts} />}
    {active !== IDLE_STATE && <BubbleMenu
      editor={editor}
      ref={menu}
      appendTo={menuContainer}
      getReferencedVirtualElement={() => {
        const { state, view } = editor;
        let live = posToDOMRect(view, state.selection.from, state.selection.to);
        if (state.selection instanceof CellSelection) {
          const { $anchorCell, $headCell } = state.selection;
          const first = (view.nodeDOM($anchorCell.pos) as HTMLElement | null)?.getBoundingClientRect();
          const last = (view.nodeDOM($headCell.pos) as HTMLElement | null)?.getBoundingClientRect();
          if (first && last) {
            const left = Math.min(first.left, last.left), top = Math.min(first.top, last.top);
            live = new DOMRect(left, top, Math.max(first.right, last.right) - left, Math.max(first.bottom, last.bottom) - top);
          }
        }
        let top = 0, left = 0, bottom = window.innerHeight, right = window.innerWidth;
        for (let parent = view.dom.parentElement; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          const bounds = parent.getBoundingClientRect();
          if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
            top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
          }
          if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
            left = Math.max(left, bounds.left); right = Math.min(right, bounds.right);
          }
        }
        const hidden = live.bottom <= top || live.top >= bottom || live.right <= left || live.left >= right;
        anchor.current = { hidden };
        return { contextElement: view.dom, getBoundingClientRect: () => live };
      }}
      role="toolbar"
      aria-label="Text formatting"
      pluginKey={TEXT_BUBBLE_MENU_KEY}
      // The default 250ms debounce makes the menu lag behind the selection.
      updateDelay={0}
      options={{
        strategy: "absolute", scrollTarget: menuContainer, placement: "top", offset: 8, flip: true, shift: true,
        onUpdate: () => {
          if (menu.current && anchor.current?.hidden) menu.current.style.visibility = "hidden";
        },
        onHide: () => { anchor.current = null; },
      }}
      shouldShow={({ editor, state, from, to }) => {
        const { selection } = state;
        if (!editor.isEditable || !editor.view.hasFocus() && !pickerOpen.current && !document.activeElement?.closest('[aria-label="Text formatting"]')) return false;
        // The link menu's URL field takes its place.
        if (!compact && isLinkEditorOpen(state)) return false;
        if (selection instanceof CellSelection) return !compact;
        if (!(selection instanceof TextSelection) || selection.empty) return false;
        if (!state.doc.textBetween(from, to).trim()) return false;

        if (selectionContainsImage(selection)) return false;
        const { $from, $to } = selection;
        // A selection in one formula offers only to make it a cloze.
        if ($from.sameParent($to) && $from.parent.type.name === "mathBlock") return flashcards;
        for (const $pos of [$from, $to]) {
          for (let depth = $pos.depth; depth > 0; depth--) {
            if (RAW_TEXT_NODES.has($pos.node(depth).type.name)) return false;
          }
        }
        return true;
      }}
      className={`${surfaceClass} z-40 flex max-w-[calc(100vw-1rem)] flex-wrap items-center gap-x-2 gap-y-0.5 px-1 ${notesShortcuts ? "py-0.5" : "py-1"} ${active.inTable ? "table-selection-toolbar" : ""}`}
      // Keep the editor selection while clicking menu buttons.
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event, toolbar) => {
        const editorDOM = editor.view.dom;
        if (!(event.target instanceof Node) || !toolbar.contains(event.target) || !editor.isEditable || editorDOM.hasAttribute("data-native-editor")) return;
        // The toolbar can overlap nearby text when it flips below a selection.
        const { clientX, clientY } = event;
        const underneath = toolbar.ownerDocument.elementsFromPoint(clientX, clientY)
          .find(element => !toolbar.contains(element));
        if (!underneath || !editorDOM.contains(underneath)) return;

        const forwarded = new MouseEvent("contextmenu", event);
        if (!underneath.dispatchEvent(forwarded)) event.preventDefault();
      }}
    >
      <div className={active.inTable ? "table-selection-groups" : "contents"}>
      {active.cells ? <TableBubbleActions editor={editor} embedded notesShortcuts={notesShortcuts} /> : active.inMathBlock ? clozeButton : <>
      {!compact && <>
      <div className="flex items-center gap-0.5">
      <DropdownMenu onOpenChange={open => { pickerOpen.current = open; }}>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="w-[5.75rem] justify-between" />}
          ref={blockTypeTrigger} aria-keyshortcuts="Alt+F10" title="Block type (Alt+F10)"
          aria-label={`Block type: ${active.blockType || "Mixed"}`}>
          {active.blockType || "Mixed"}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-max" onMouseDown={event => event.preventDefault()}
          finalFocus={() => { editor.commands.focus(); return false; }}>
          <DropdownMenuRadioGroup value={active.blockType}>
            {BLOCK_TYPES.map(choice => (
              <DropdownMenuRadioItem key={choice.label} value={choice.label} showIndicator={false} closeOnClick
                disabled={!active.availableBlockTypes.includes(choice.type)}
                onClick={() => {
                  if (choice.label !== active.blockType) editor.commands.command(setSelectedBlockType(choice.type, choice.attrs));
                }}>
                {choice.label}
                {notesShortcuts && <Kbd className="ml-auto">{formatKeys(action(choice.shortcut).keys)}</Kbd>}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      </div>
      <span aria-hidden="true" className="h-4 w-px bg-border" />
      </>}
      <div role="group" aria-label="Text style" className="flex items-center gap-0.5">
        <MarkButton
          label="Bold"
          hint={formatKeys(action("text.bold").keys)}
          pressed={active.bold}
          onToggle={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold />
        </MarkButton>
        <MarkButton
          label="Italic"
          hint={formatKeys(action("text.italic").keys)}
          pressed={active.italic}
          onToggle={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic />
        </MarkButton>
        {!compact && <>
        <MarkButton
          label="Underline"
          hint={formatKeys(action("text.underline").keys)}
          pressed={active.underline}
          onToggle={() => editor.chain().focus().toggleUnderline().run()}
        >
          <Underline />
        </MarkButton>
        <MarkButton
          label="Strikethrough"
          hint={formatKeys(action("text.strike").keys)}
          pressed={active.strike}
          onToggle={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough />
        </MarkButton>
        </>}
      </div>
      <span aria-hidden="true" className="h-4 w-px bg-border" />
      {!compact && <>
      <div role="group" aria-label="Code and math" className="flex items-center gap-0.5">
        <MarkButton
          label="Inline code"
          hint={formatKeys(action("text.code").keys)}
          pressed={active.code}
          onToggle={() => editor.chain().focus().toggleCode().run()}
        >
          <Code />
        </MarkButton>
        <MarkButton
          label="Inline math"
          hint={formatKeys(action("math.inline").keys)}
          pressed={active.inlineMath}
          onToggle={() => editor.chain().focus().toggleInlineMath().run()}
        >
          <Radical />
        </MarkButton>
        <MarkButton
          label="Math block"
          hint={formatKeys(action("math.block").keys)}
          pressed={false}
          disabled={!active.canMathBlock}
          onToggle={() => editor.chain().focus().toggleMathBlock().run()}
        >
          <Sigma />
        </MarkButton>
      </div>
      <span aria-hidden="true" className="h-4 w-px bg-border" />
      <div role="group" aria-label="Bullets" className="flex items-center">
        <MarkButton
          label="Bullet list"
          hint={formatKeys(action("list.bullet").keys)}
          pressed={active.bulletList}
          disabled={!active.canToggleBullets}
          onToggle={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List />
        </MarkButton>
        {/* A Markdown file has nowhere to keep a list's style. */}
        {!editor.schema.nodes.markdownSource && <DropdownMenu onOpenChange={open => { pickerOpen.current = open; }}>
          <DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label="Bullet styles" />}
            disabled={!active.canSetBulletStyle}>
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-40" onMouseDown={event => event.preventDefault()}
            finalFocus={() => { editor.commands.focus(); return false; }}>
            <DropdownMenuRadioGroup value={active.bulletStyle}>
              {BULLET_STYLES.map(style => <DropdownMenuRadioItem key={style} value={style} closeOnClick
                onClick={() => setBulletStyle(editor, style)}>
                <BulletMarker style={style} />
                {style[0].toUpperCase() + style.slice(1)}
              </DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
      <span aria-hidden="true" className="h-4 w-px bg-border" />
      </>}
      <div role="group" aria-label={compact ? "Highlight" : "Highlight and link"} className="flex items-center gap-0.5">
        <div className="flex items-center">
          <MarkButton
            label="Highlight"
            hint={formatKeys(action("text.highlight").keys)}
            pressed={active.highlight}
            onToggle={() => editor.chain().focus().toggleHighlight().run()}
          >
            <Highlighter />
          </MarkButton>
          {!compact && <DropdownMenu onOpenChange={open => { pickerOpen.current = open; }}>
            <DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label="Highlight colours" />}>
              <ChevronDown />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-40" onMouseDown={event => event.preventDefault()}
              finalFocus={() => { editor.commands.focus(); return false; }}>
              <DropdownMenuRadioGroup value={active.highlight ? active.highlightColor ?? "" : ""}>
                {HIGHLIGHT_COLORS.map(color => <DropdownMenuRadioItem key={color} value={color} closeOnClick
                  onClick={() => editor.chain().focus().setHighlight({ color }).run()}>
                  <span className="note-highlight size-4 rounded-sm" data-color={color} />
                  {color[0].toUpperCase() + color.slice(1)}
                </DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => editor.chain().focus().unsetHighlight().run()}>Remove highlight</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
        {!compact && <MarkButton
          label="Link"
          hint={formatKeys(action("link.edit").keys)}
          pressed={active.link}
          onToggle={() => editor.commands.openLinkEditor()}
        >
          <Link />
        </MarkButton>}
      </div>
      {flashcards && <span aria-hidden="true" className="h-4 w-px bg-border" />}
      {flashcards && <div role="group" aria-label="Flashcards" className="flex min-w-0 flex-wrap items-center gap-0.5">
        {clozeButton}
        {groupCardActions.filter(item => active.groupActions.includes(item.title)).map(item => <button key={item.title} type="button" className="max-w-full truncate rounded-md px-2 py-1 text-xs hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground" title={notesShortcuts ? `${item.hint} (${insertItemHint(item, true)})` : item.hint} onClick={() => item.run(editor, editor.state.selection, { insertImages: () => {} })}>{item.title}</button>)}
        {!compact && active.canJoinClozes && (
          <MarkButton
            label="Join clozes"
            hint={notesShortcuts ? formatKeys(action("card.joinClozes").keys) : "Hide selected answers together on one card"}
            pressed={false}
            onToggle={() => editor.chain().focus().joinClozes().run()}
          >
            <Combine />
          </MarkButton>
        )}
        {!compact && active.canMakeClozeNote && (
          <MarkButton
            label="Make one note"
            hint={notesShortcuts ? formatKeys(action("card.makeNote").keys) : "Show these blocks together on each of their cloze cards"}
            pressed={false}
            onToggle={() => editor.chain().focus().makeClozeNote().run()}
          >
            <Group />
          </MarkButton>
        )}
      </div>}
      {!compact && active.inTable && <TableBubbleActions editor={editor} embedded notesShortcuts={notesShortcuts} />}
      </>}
      </div>
    </BubbleMenu>}
    </>
  );
}

function MarkButton({
  label,
  hint,
  pressed,
  disabled,
  onToggle,
  children,
}: {
  label: string;
  hint: string;
  pressed: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (<ToolButton label={label} hint={hint} pressed={pressed} variant={pressed ? "default" : "ghost"} disabled={disabled} onClick={onToggle}>{children}</ToolButton>);
}
