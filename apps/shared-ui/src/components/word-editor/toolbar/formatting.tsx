import { toast } from "sonner";
import { Suspense, useRef, useState, useEffect, type ReactNode } from "react";
import { FolioUIProvider } from "@stll/folio-react";
import { HyperlinkDialog, InsertSymbolDialog, ImagePropertiesDialog } from "@stll/folio-react/dialogs";
import { setSpaceBefore, setSpaceAfter } from "@stll/folio-core/prosemirror/commands/paragraph";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";
import * as commands from "@stll/folio-core/prosemirror";
import { TextSelection, type Command } from "@tiptap/pm/state";
import {
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Link,
  Image,
  Table,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  List,
  ListOrdered,
  IndentDecrease,
  IndentIncrease,
  RemoveFormatting,
  Minus,
  Plus,
  Highlighter,
  Baseline,
  Subscript,
  Superscript,
  AlignVerticalSpaceAround,
} from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { expectImageAttrs } from "@stll/folio-core/prosemirror/attrs";
import { applyImageProperties } from "@stll/folio-core/prosemirror/commands/image";
import { folioComponents } from "../folio-components";
import { resolveHighlightToCss } from "@stll/folio-core/utils/colorResolver";
import { formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { Menu, MenuItem, WordFocus, type WordControlsProps } from "./shared";
import { ColourPicker, TablePicker } from "./pickers";
import { ContextTools } from "./context-tools";
import { ImageSizeDialog } from "./image-size";
import { caretSectionIndex } from "./section";
import { PageSetupDialog } from "./page-setup";
import { InsertLayoutMenus } from "./insert-layout";
import { StyleFontControls } from "./style-font";

export function WordToolbar(props: WordControlsProps) {
  const { editor, selection, mode, disabled, ruler, setRuler, onComment } = props;
  const [dialog, setDialog] = useState<"link" | "page" | "symbol" | "image" | "image-size" | null>(null);
  const [sectionScope, setSectionScope] = useState<"all" | "section">("all");
  const imageInput = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    element.scrollLeft = 0;
    const fade = () => {
      const left = element.scrollLeft > 1;
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      element.style.maskImage =
        left || right
          ? `linear-gradient(to right, ${left ? "transparent, black 12px" : "black"}, ${right ? "black calc(100% - 12px), transparent" : "black"})`
          : "none";
    };
    const observer = new ResizeObserver(fade);
    observer.observe(element);
    element.addEventListener("scroll", fade, { passive: true });
    fade();
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", fade);
    };
  }, []);
  const readonly = disabled || mode === "viewing";
  const run = (command: Command) => {
    if (readonly) return;
    const engine = editor.current?.getEditor();
    const view = editor.current?.getEditorRef()?.getActiveView();
    if (engine && view) {
      executeEditorCommand(view, command);
      view.focus();
    }
  };
  const openLink = () => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    if (view && view.state.selection.empty) {
      const { $from } = view.state.selection;
      const link = commands.getHyperlinkAttrs(view.state);
      if (link) {
        const ranges: { from: number; to: number }[] = [];
        $from.parent.forEach((node, offset) => {
          const from = $from.start() + offset;
          const to = from + node.nodeSize;
          if (!node.marks.some(mark => mark.type.name === "hyperlink" && mark.attrs.href === link.href)) return;
          const previous = ranges[ranges.length - 1];
          if (previous?.to === from) previous.to = to;
          else ranges.push({ from, to });
        });
        const range = ranges.find(range => range.from <= $from.pos && range.to >= $from.pos);
        if (range) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, range.from, range.to)));
      }
    }
    setDialog("link");
  };
  const state = editor.current?.getEditor()?.getState();
  const image =
    state?.selection.$from.nodeAfter?.type.name === "image"
      ? { pos: state.selection.from, node: state.selection.$from.nodeAfter }
      : null;
  const replacingImage = useRef(false);
  const imageTarget = useRef<typeof image>(null);
  const dialogImage = imageTarget.current;
  const imageAttrs = dialogImage ? expectImageAttrs(dialogImage.node) : null;
  const size = (selection?.textFormatting.fontSize ?? 24) / 2;
  const model = editor.current?.getEditor()?.getDocument();
  const sectionIndex = caretSectionIndex(editor);
  const section =
    model?.package.document.sections?.[sectionIndex]?.properties ?? model?.package.document.finalSectionProperties;
  const tool = (label: string, icon: ReactNode, command: Command, active?: boolean, hint?: string) => (
    <ToolButton
      key={label}
      label={label}
      hint={hint ? formatKeys(hint.replace(/Ctrl\+/g, "Mod-").replace(/\+/g, "-")) : undefined}
      className="size-7 shrink-0"
      pressed={active}
      disabled={disabled || mode === "viewing"}
      onClick={() => run(command)}
    >
      {icon}
    </ToolButton>
  );

  useEffect(() => {
    const shortcuts: [string, () => void][] = [
      ["Mod-Shift-v", () => {
        void navigator.clipboard.readText().then((text) => {
          const view = editor.current?.getEditorRef()?.getActiveView();
          if (view && !view.isDestroyed && text) { view.pasteText(text); view.focus(); }
        }).catch(() => toast.error("Could not read clipboard"));
      }],
      ["Mod-b", () => run(commands.toggleBold)],
      ["Mod-i", () => run(commands.toggleItalic)],
      ["Mod-u", () => run(commands.toggleUnderline)],
      ["Mod-l", openLink],
      ["Mod-Shift-7", () => run(commands.toggleNumberedList)],
      ["Mod-Shift-8", () => run(commands.toggleBulletList)],
      ["Mod-e", () => run(commands.alignCenter)],
      ["Mod-r", () => run(commands.alignRight)],
      ["Mod-j", () => run(commands.alignJustify)],
      ["Mod-]", () => run(commands.increaseIndent())],
      ["Mod-[", () => run(commands.decreaseIndent())],
      ["Mod-Enter", () => run(commands.insertPageBreak)],
      ["Mod-Alt-m", onComment],
      ["Mod-f", () => editor.current?.openFind()],
      ["Mod-h", () => editor.current?.openReplace()],
      ["Mod-\\", () => run(commands.clearFormatting)],
      ...Array.from({ length: 7 }, (_, level): [string, () => void] => [
        `Mod-Alt-${level}`,
        () => {
          const state = editor.current?.getEditor()?.getState();
          if (!state) return;
          const index = commands.getDocumentBuiltInStyles(state);
          const id = level ? index.styleIdForHeadingLevel(level - 1) : index.styleIdForBuiltInName("Normal");
          run(commands.applyStyle(id ?? (level ? `Heading${level}` : "Normal")));
        },
      ]),
    ];
    const keydown = (event: KeyboardEvent) => {
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (!view || !(event.target instanceof Node) || !view.dom.contains(event.target) || event.isComposing) return;
      const match = shortcuts.find(([key]) => {
        if (matchesShortcut(event, key)) return true;
        const digit = /^Mod-(Alt|Shift)-([0-8])$/.exec(key);
        return (
          !!digit &&
          (event.metaKey || event.ctrlKey) &&
          event.code === `Digit${digit[2]}` &&
          event.altKey === (digit[1] === "Alt") &&
          event.shiftKey === (digit[1] === "Shift")
        );
      });
      if (!match) return;
      event.preventDefault();
      event.stopPropagation();
      if (!readonly || match[0] === "Mod-f" || match[0] === "Mod-h") match[1]();
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  const alignment = selection?.paragraphFormatting.alignment;
  const AlignmentIcon =
    alignment === "center"
      ? AlignCenter
      : alignment === "right" || alignment === "end"
        ? AlignRight
        : alignment === "both"
          ? AlignJustify
          : AlignLeft;
  return (
    <WordFocus value={() => editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}>
      <FolioUIProvider components={folioComponents}>
        <div className="relative shrink-0 min-w-0">
          <div
            ref={row}
            role="toolbar"
            aria-label="Word formatting"
            className="word-formatting-toolbar flex flex-nowrap items-center bg-background px-2 py-1"
            style={{
              overflowX: "auto",
              gap: 6,
              scrollbarWidth: "none",
              maskImage: "linear-gradient(to right, black calc(100% - 12px), transparent)",
            }}
            onMouseDown={(event) => {
              if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
            }}
          >
            <div className="flex shrink-0 items-center gap-0.5">
              <ToolButton
                className="size-7"
                label="Undo"
                hint={formatKeys("Mod-z")}
                disabled={readonly || !editor.current?.getEditor()?.canUndo()}
                onClick={() => {
                  editor.current?.undo();
                  editor.current?.focus();
                }}
              >
                <Undo2 />
              </ToolButton>
              <ToolButton
                className="size-7"
                label="Redo"
                hint={formatKeys("Mod-Shift-z")}
                disabled={readonly || !editor.current?.getEditor()?.canRedo()}
                onClick={() => {
                  editor.current?.redo();
                  editor.current?.focus();
                }}
              >
                <Redo2 />
              </ToolButton>
            </div>
            <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} />
            <div className="flex shrink-0 items-center gap-0.5">
              <ToolButton
                className="size-7"
                label="Decrease font size"
                disabled={readonly}
                onClick={() => run(commands.setFontSize(Math.max(1, size - 1) * 2))}
              >
                <Minus />
              </ToolButton>
              <input
                key={size}
                aria-label="Font size"
                className="h-7 w-9 rounded bg-muted/50 text-center text-xs outline-none focus:bg-muted"
                type="number"
                min={1}
                max={400}
                defaultValue={size}
                disabled={readonly}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                onBlur={(event) => {
                  const value = Number(event.currentTarget.value);
                  if (value >= 1 && value <= 400 && value !== size) run(commands.setFontSize(value * 2));
                }}
              />
              <ToolButton
                className="size-7"
                label="Increase font size"
                disabled={readonly}
                onClick={() => run(commands.setFontSize(Math.min(400, size + 1) * 2))}
              >
                <Plus />
              </ToolButton>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {tool("Bold", <Bold />, commands.toggleBold, selection?.textFormatting.bold, "Ctrl+B")}
              {tool("Italic", <Italic />, commands.toggleItalic, selection?.textFormatting.italic, "Ctrl+I")}
              {tool(
                "Underline",
                <Underline />,
                commands.toggleUnderline,
                !!selection?.textFormatting.underline,
                "Ctrl+U",
              )}
              {tool("Strikethrough", <Strikethrough />, commands.toggleStrike, selection?.textFormatting.strike)}
              {tool(
                "Subscript",
                <Subscript />,
                commands.toggleSubscript,
                selection?.textFormatting.vertAlign === "subscript",
              )}
              {tool(
                "Superscript",
                <Superscript />,
                commands.toggleSuperscript,
                selection?.textFormatting.vertAlign === "superscript",
              )}
              <ColourPicker
                label="Text colour"
                icon={<Baseline className="size-4" />}
                colour={selection?.textFormatting.color?.rgb}
                disabled={readonly}
                none="Automatic"
                onChange={(value) => run(value ? commands.setTextColor({ rgb: value }) : commands.clearTextColor)}
              />
              <ColourPicker
                label="Highlight"
                icon={<Highlighter className="size-4" />}
                highlight
                colour={
                  selection?.textFormatting.highlight
                    ? resolveHighlightToCss(selection.textFormatting.highlight)?.replace(/^#/, "")
                    : undefined
                }
                disabled={readonly}
                none="None"
                onChange={(value) => run(value ? commands.setHighlight(`#${value}`) : commands.clearHighlight)}
              />
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <ToolButton
                className="size-7"
                label="Link"
                hint={formatKeys("Mod-l")}
                disabled={readonly}
                onClick={openLink}
              >
                <Link />
              </ToolButton>
              <ToolButton
                className="size-7"
                label="Image"
                disabled={readonly}
                onClick={() => imageInput.current?.click()}
              >
                <Image />
              </ToolButton>
              <TablePicker
                disabled={readonly}
                icon={<Table className="size-4" />}
                insert={(rows, columns) => {
                  run(commands.insertTable(rows, columns));
                }}
              />
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <Menu label="Alignment" disabled={readonly} icon={<AlignmentIcon className="size-4" />}>
                {[
                  ["Left", "left", commands.alignLeft],
                  ["Centre", "center", commands.alignCenter],
                  ["Right", "right", commands.alignRight],
                  ["Justify", "both", commands.alignJustify],
                ].map(([label, value, command]) =>
                  typeof label === "string" && typeof command === "function" ? (
                    <MenuItem
                      key={label}
                      label={label}
                      action={() => run(command)}
                      checked={alignment === value || (!alignment && value === "left")}
                    />
                  ) : null,
                )}
              </Menu>
              <Menu label="Line spacing" disabled={readonly} icon={<AlignVerticalSpaceAround className="size-4" />}>
                <p className="px-1.5 py-1 text-xs text-muted-foreground">Line spacing</p>
                {[1, 1.15, 1.5, 2].map((value) => (
                  <MenuItem
                    key={value}
                    label={`${value}`}
                    action={() => run(commands.setLineSpacing(value * 240, "auto"))}
                    checked={(selection?.paragraphFormatting.lineSpacing ?? 240) === value * 240}
                  />
                ))}
                <label className="flex items-center gap-2 p-1.5 text-sm">
                  Custom
                  <input
                    aria-label="Custom line spacing"
                    type="number"
                    className="w-16 rounded bg-muted p-1"
                    min="0.5"
                    max="10"
                    step="0.05"
                    defaultValue={Number(((selection?.paragraphFormatting.lineSpacing ?? 240) / 240).toFixed(2))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        const value = Number(event.currentTarget.value);
                        if (value >= 0.5 && value <= 10) run(commands.setLineSpacing(value * 240, "auto"));
                      }
                    }}
                  />
                </label>
                <p className="px-1.5 py-1 text-xs text-muted-foreground">Paragraph spacing</p>
                <MenuItem
                  label="Space before paragraph"
                  checked={!!selection?.paragraphFormatting.spaceBefore}
                  action={() => run(setSpaceBefore(selection?.paragraphFormatting.spaceBefore ? 0 : 120))}
                />
                <MenuItem
                  label="Space after paragraph"
                  checked={!!selection?.paragraphFormatting.spaceAfter}
                  action={() => run(setSpaceAfter(selection?.paragraphFormatting.spaceAfter ? 0 : 120))}
                />
              </Menu>
              {tool(
                "Bullets",
                <List />,
                commands.toggleBulletList,
                selection?.listState.type === "bullet",
                "Ctrl+Shift+8",
              )}
              {tool(
                "Numbering",
                <ListOrdered />,
                commands.toggleNumberedList,
                selection?.listState.type === "numbered",
                "Ctrl+Shift+7",
              )}
              <Menu
                label="Numbering options"
                disabled={readonly || selection?.listState.type !== "numbered"}
                icon={<></>}
              >
                <MenuItem label="Restart numbering" action={() => run(commands.restartNumbering)} />
                <MenuItem
                  label="Continue numbering"
                  disabled={
                    !state ||
                    commands.listNumberingMenuState(state).type === "none" ||
                    !commands.continueNumbering(state)
                  }
                  action={() => run(commands.continueNumbering)}
                />
                <MenuItem label="Increase list level" action={() => run(commands.increaseListLevel)} />
                <MenuItem label="Decrease list level" action={() => run(commands.decreaseListLevel)} />
              </Menu>
              {tool("Outdent", <IndentDecrease />, commands.decreaseIndent(), undefined, "Ctrl+[")}
              {tool("Indent", <IndentIncrease />, commands.increaseIndent(), undefined, "Ctrl+]")}
            </div>
            {tool("Clear formatting", <RemoveFormatting />, commands.clearFormatting, undefined, "Ctrl+\\")}
            <InsertLayoutMenus
              editor={editor}
              disabled={readonly}
              ruler={ruler}
              setRuler={setRuler}
              onComment={onComment}
              run={run}
              openDialog={setDialog}
              scope={sectionScope}
              setScope={setSectionScope}
            />
          </div>
          <ContextTools
            editor={editor}
            selection={selection}
            disabled={readonly}
            run={run}
            onImageProperties={() => {
              imageTarget.current = image;
              setDialog("image");
            }}
            onReplaceImage={() => {
              imageTarget.current = image;
              replacingImage.current = true;
              imageInput.current?.click();
            }}
            onImageSize={() => {
              imageTarget.current = image;
              setDialog("image-size");
            }}
          />
          <input
            ref={imageInput}
            hidden
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              const view = editor.current?.getEditorRef()?.getActiveView();
              if (file && view) {
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result !== "string") return;
                  const image = new window.Image();
                  image.onload = () => {
                    const width = Math.min(624, image.naturalWidth);
                    const height = (image.naturalHeight * width) / image.naturalWidth;
                    if (replacingImage.current && imageTarget.current) {
                      const target = imageTarget.current;
                      view.dispatch(
                        view.state.tr.setNodeMarkup(target.pos, undefined, {
                          ...target.node.attrs,
                          src: image.src,
                          rId: undefined,
                        }),
                      );
                      replacingImage.current = false;
                    } else view.pasteHTML(`<img src="${image.src}" width="${width}" height="${height}" />`);
                    view.focus();
                  };
                  image.src = reader.result;
                };
                reader.readAsDataURL(file);
              }
              event.target.value = "";
            }}
          />
          <Suspense fallback={null}>
            {dialog === "image-size" && dialogImage && (
              <ImageSizeDialog
                node={dialogImage.node}
                onClose={() => setDialog(null)}
                onApply={(width, height) => {
                  const view = editor.current?.getEditorRef()?.getActiveView();
                  if (view) {
                    view.dispatch(
                      view.state.tr.setNodeMarkup(dialogImage.pos, undefined, {
                        ...dialogImage.node.attrs,
                        width,
                        height,
                      }),
                    );
                    view.focus();
                  }
                  setDialog(null);
                }}
              />
            )}
            {dialog === "image" && dialogImage && (
              <ImagePropertiesDialog
                currentData={{
                  alt: imageAttrs?.alt ?? undefined,
                  borderWidth: imageAttrs?.borderWidth ?? undefined,
                  borderColor: imageAttrs?.borderColor ?? undefined,
                  borderStyle: imageAttrs?.borderStyle ?? undefined,
                }}
                isOpen
                onClose={() => setDialog(null)}
                onApply={(data) => {
                  const view = editor.current?.getEditorRef()?.getActiveView();
                  if (view) applyImageProperties(view, dialogImage.pos, data);
                  setDialog(null);
                }}
              />
            )}
            {dialog === "symbol" && (
              <InsertSymbolDialog
                isOpen
                onClose={() => setDialog(null)}
                onInsert={(text) => {
                  const engine = editor.current?.getEditor();
                  const view = engine?.getView();
                  if (view && engine)
                    engine.replaceCanonicalStoryText({
                      view,
                      story: "main",
                      intent: {
                        from: view.state.selection.from,
                        to: view.state.selection.to,
                        text,
                      },
                    });
                  setDialog(null);
                  requestAnimationFrame(() => editor.current?.focus());
                }}
              />
            )}
            {dialog === "link" && (
              <HyperlinkDialog
                isOpen
                onClose={() => setDialog(null)}
                currentData={state ? commands.getHyperlinkAttrs(state) ?? undefined : undefined}
                selectedText={editor.current?.getSelectionText()}
                onRemove={() => {
                  run(commands.removeHyperlink);
                  setDialog(null);
                  requestAnimationFrame(() => editor.current?.focus());
                }}
                onSubmit={(value) => {
                  run(
                    value.displayText
                      ? commands.insertHyperlink(value.displayText, value.href, value.tooltip)
                      : commands.setHyperlink(value.href, value.tooltip),
                  );
                  setDialog(null);
                  requestAnimationFrame(() => editor.current?.focus());
                }}
              />
            )}
            {dialog === "page" && (
              <PageSetupDialog
                currentProps={section}
                scope={sectionScope}
                onScopeChange={setSectionScope}
                isOpen
                onClose={() => setDialog(null)}
                onApply={(value) => {
                  editor.current?.getEditor()?.applyCanonicalSectionProperties(value, sectionScope === "all" ? "all" : sectionIndex);
                  setDialog(null);
                  requestAnimationFrame(() => editor.current?.focus());
                }}
              />
            )}
          </Suspense>
        </div>
      </FolioUIProvider>
    </WordFocus>
  );
}
