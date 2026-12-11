import { toast } from "sonner";
import { Suspense, useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import { FolioUIProvider } from "@stll/folio-react";
import { InsertSymbolDialog } from "@stll/folio-react/dialogs";
import { setSpaceBefore, setSpaceAfter } from "@stll/folio-core/prosemirror/commands/paragraph";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";
import * as commands from "@stll/folio-core/prosemirror";
import { TextSelection, type Command } from "@tiptap/pm/state";
import {
  AArrowDown,
  AArrowUp,
  ArrowDownToLine,
  ArrowUpToLine,
  Bold,
  Italic,
  Underline,
  Link,
  Image,
  Table,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  List,
  ListOrdered,
  Highlighter,
  Baseline,
  AlignVerticalSpaceAround,
  CaseSensitive,
  MoreHorizontal,
  IndentDecrease,
  IndentIncrease,
  RemoveFormatting,
  Strikethrough,
  Subscript,
  Superscript,
  Type,
} from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { folioComponents } from "../folio-components";
import { resolveHighlightToCss } from "@stll/folio-core/utils/colorResolver";
import { formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menu, MenuItem, useWordModel, SubMenu, WordFocus, type WordControlsProps } from "./shared";
import { ColourPicker, TablePicker } from "./pickers";
import { CaptionDialog, captionTarget } from "../caption";
import { WordContextMenu } from "../context-menu";
import { WordLinkMenu } from "../link-menu";
import { ContextTools } from "./context-tools";
import { insertImageFile } from "../insert-image";
import { ImageDescriptionDialog } from "./image-description";
import { ImageSizeDialog } from "./image-size";
import { caretSectionIndex } from "./section";
import { PageSetupDialog } from "./page-setup";
import { InsertLayoutMenus } from "./insert-layout";
import { ListPresets } from "./list-presets";
import { StyleFontControls } from "./style-font";

export function WordToolbar(props: WordControlsProps) {
  const { editor, selection, mode, disabled, onComment } = props;
  const [dialog, setDialog] = useState<"link" | "page" | "symbol" | "image" | "image-size" | null>(null);
  const [caption, setCaption] = useState<ReturnType<typeof captionTarget>>(null);
  const openCaption = (tablePos?: number) => {
    const target = captionTarget(editor.current, tablePos);
    if (target) setCaption(target);
  };
  const [sectionScope, setSectionScope] = useState<"all" | "section">("all");
  const imageInput = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const [collapse, setCollapse] = useState(0);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      setCollapse(0);
    });
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const groups = Array.from(element.children);
    const occupied = groups.reduce((sum, group) => sum + group.getBoundingClientRect().width, 0)
      + Math.max(0, groups.length - 1) * parseFloat(style.columnGap)
      + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    if (occupied > element.clientWidth + 1 && collapse < 6) setCollapse(collapse + 1);
  }, [width, collapse]);
  const compactSpacing = collapse >= 1;
  const compactInsert = collapse >= 4;
  const compactFont = collapse >= 2;
  const compactFormatting = collapse >= 3;
  const compactSize = collapse >= 5;
  const narrow = collapse >= 6;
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
  const openImage = () => { replacingImage.current = false; imageTarget.current = null; imageInput.current?.click(); };
  const replaceImage = () => { imageTarget.current = image; replacingImage.current = true; imageInput.current?.click(); };
  const imageProperties = () => { imageTarget.current = image; setDialog("image"); };
  const imageSize = () => { imageTarget.current = image; setDialog("image-size"); };
  const dialogImage = imageTarget.current;
  const size = (selection?.textFormatting.fontSize ?? 24) / 2;
  const model = useWordModel(editor);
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
  const alignmentItems = <>{([
                  ["Left", "left", commands.alignLeft, AlignLeft],
                  ["Centre", "center", commands.alignCenter, AlignCenter],
                  ["Right", "right", commands.alignRight, AlignRight],
                  ["Justify", "both", commands.alignJustify, AlignJustify],
                ] as const).map(([label, value, command, icon]) => (
                  <MenuItem key={label} label={label} icon={icon} action={() => run(command)}
                    checked={alignment === value || (!alignment && value === "left")} />
                ))}</>;
  const colourTools = <>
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
  </>;
  const spacingItems = <>                <p className="px-1.5 py-1 text-xs text-muted-foreground">Line spacing</p>
                {[1, 1.15, 1.5, 2].map((value) => (
                  <MenuItem
                    key={value}
                    label={`${value}`}
                    icon={AlignVerticalSpaceAround}
                    action={() => run(commands.setLineSpacing(value * 240, "auto"))}
                    checked={(selection?.paragraphFormatting.lineSpacing ?? 240) === value * 240}
                  />
                ))}
                <label className="flex items-center gap-2 p-1.5 text-sm">
                  <AlignVerticalSpaceAround aria-hidden="true" className="size-3.5 shrink-0" />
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
                        event.preventDefault();
                        const value = Number(event.currentTarget.value);
                        if (value >= 0.5 && value <= 10) run(commands.setLineSpacing(value * 240, "auto"));
                      }
                    }}
                  />
                </label>
                <DropdownMenuSeparator />
                <p className="px-1.5 py-1 text-xs text-muted-foreground">Paragraph spacing</p>
                <MenuItem
                  label="Space before paragraph" icon={ArrowUpToLine}
                  checked={!!selection?.paragraphFormatting.spaceBefore}
                  action={() => run(setSpaceBefore(selection?.paragraphFormatting.spaceBefore ? 0 : 120))}
                />
                <MenuItem
                  label="Space after paragraph" icon={ArrowDownToLine}
                  checked={!!selection?.paragraphFormatting.spaceAfter}
                  action={() => run(setSpaceAfter(selection?.paragraphFormatting.spaceAfter ? 0 : 120))}
                />
                <DropdownMenuSeparator />
                <MenuItem label="Indent less" icon={IndentDecrease} action={() => run(commands.decreaseIndent())} />
                <MenuItem label="Indent more" icon={IndentIncrease} action={() => run(commands.increaseIndent())} /></>;
  const sizeItems = <>
    <MenuItem label="Increase font size" icon={AArrowUp} disabled={size >= 400} action={() => run(commands.setFontSize(Math.min(400, size + 1) * 2))} />
    <MenuItem label="Decrease font size" icon={AArrowDown} disabled={size <= 1} action={() => run(commands.setFontSize(Math.max(1, size - 1) * 2))} />
    <DropdownMenuSeparator />
    {[8,9,10,11,12,14,16,18,20,24,28,36,48,72].map(value =>
    <MenuItem key={value} label={String(value)} icon={Type} checked={value === size} action={() => run(commands.setFontSize(value * 2))} />)}
    <label className="flex items-center gap-2 px-1.5 py-1 text-sm">
      <Type aria-hidden="true" className="size-3.5 shrink-0" />
      Custom
      <input aria-label="Custom font size" type="number" defaultValue={size} min={1} max={400} className="h-7 w-16 rounded bg-muted px-2"
        onKeyDown={event => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); const value = Number(event.currentTarget.value); if (value >= 1 && value <= 400) run(commands.setFontSize(value * 2)); } }} />
    </label></>;
  const formattingItems = <>
    <MenuItem label="Strikethrough" icon={Strikethrough} checked={selection?.textFormatting.strike} action={() => run(commands.toggleStrike)} />
    <MenuItem label="Subscript" icon={Subscript} checked={selection?.textFormatting.vertAlign === "subscript"} action={() => run(commands.toggleSubscript)} />
    <MenuItem label="Superscript" icon={Superscript} checked={selection?.textFormatting.vertAlign === "superscript"} action={() => run(commands.toggleSuperscript)} />
    <MenuItem label="Clear formatting" icon={RemoveFormatting} action={() => run(commands.clearFormatting)} />
  </>;
  return (
    <WordFocus value={() => editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}>
      <FolioUIProvider components={folioComponents}>
        <div className="relative shrink-0 min-w-0">
          <div
            ref={row}
            role="toolbar"
            aria-label="Word formatting"
            className="word-formatting-toolbar flex flex-nowrap items-center bg-background px-2 py-1"
            onMouseDown={(event) => {
              if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
            }}
          >

            <div className="word-tool-group">
              <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} controls="style" />
              {!compactFont && <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} controls="font" />}
              {!compactSize && <Menu label={String(size)} ariaLabel="Font size" width={36} disabled={readonly} chevron={false}>{sizeItems}</Menu>}
            </div>
            <div className="word-tool-group">
              {tool("Bold", <Bold />, commands.toggleBold, selection?.textFormatting.bold, "Ctrl+B")}
              {tool("Italic", <Italic />, commands.toggleItalic, selection?.textFormatting.italic, "Ctrl+I")}
              {tool("Underline", <Underline />, commands.toggleUnderline, !!selection?.textFormatting.underline, "Ctrl+U")}
              {!compactFormatting && colourTools}
              {!narrow && <Menu label="More formatting" icon={<CaseSensitive className="size-4" />} chevron={false} disabled={readonly}>
                {compactFormatting && <div className="flex gap-1 px-1">{colourTools}</div>}
                {formattingItems}
              </Menu>}
            </div>
            <div className="word-tool-group">
              {tool("Bullets", <List />, commands.toggleBulletList, selection?.listState.type === "bullet", "Ctrl+Shift+8")}
              {tool("Numbering", <ListOrdered />, commands.toggleNumberedList, selection?.listState.type === "numbered", "Ctrl+Shift+7")}
              <ListPresets disabled={readonly} run={run} state={state ?? undefined} />
              {!narrow && <Menu label="Align" disabled={readonly} icon={<AlignmentIcon className="size-4" />}>{alignmentItems}</Menu>}
              {!compactSpacing && <Menu label="Spacing" disabled={readonly} icon={<AlignVerticalSpaceAround className="size-4" />}>{spacingItems}</Menu>}
            </div>
            <div className="word-tool-group">
              {!compactInsert && <>
                <ToolButton label="Link" hint={formatKeys("Mod-l")} disabled={readonly} onClick={openLink}><Link /></ToolButton>
                <ToolButton label="Image" disabled={readonly} onClick={openImage}><Image /></ToolButton>
                <TablePicker disabled={readonly} icon={<Table className="size-4" />} insert={(rows, columns) => run(commands.insertTable(rows, columns))} />
              </>}
              <InsertLayoutMenus editor={editor} disabled={readonly} onComment={onComment} run={run}
                openDialog={setDialog} onCaption={openCaption} scope={sectionScope} setScope={setSectionScope}
                collapsed={compactInsert} narrow={narrow} onLink={openLink} onImage={openImage} />
              {compactSpacing && <Menu label="More tools" icon={<MoreHorizontal className="size-4" />} chevron={false} disabled={readonly}>
                {compactFont && <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} controls="font-menu" />}
                {compactSize && <SubMenu label="Font size" icon={Type} value={String(size)}>{sizeItems}</SubMenu>}
                {narrow && <SubMenu label="More formatting" icon={CaseSensitive}><div className="flex gap-1 px-1">{colourTools}</div>{formattingItems}</SubMenu>}
                {(compactFont || compactSize || narrow) && <DropdownMenuSeparator />}
                {narrow && <SubMenu label="Align" icon={AlignmentIcon}>{alignmentItems}</SubMenu>}
                <SubMenu label="Spacing" icon={AlignVerticalSpaceAround}>{spacingItems}</SubMenu>
              </Menu>}
            </div>
          </div>
          <WordContextMenu onCaption={openCaption} editor={editor} selection={selection} disabled={readonly} run={run} onImage={openImage} onLink={openLink} onComment={onComment} onReplaceImage={replaceImage} onImageSize={imageSize} onImageProperties={imageProperties} />
          <WordLinkMenu editor={editor} selection={selection} editing={dialog === "link"} setEditing={open => setDialog(open ? "link" : null)} run={run} />
          <ContextTools
            onCaption={openCaption}
            editor={editor}
            selection={selection}
            disabled={readonly}
            run={run}
            onImageProperties={imageProperties}
            onReplaceImage={replaceImage}
            onImageSize={imageSize}
          />
          {caption && !readonly && <CaptionDialog instance={editor.current} target={caption} close={() => setCaption(null)} />}
          <input
            ref={imageInput}
            hidden
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              const view = editor.current?.getEditorRef()?.getActiveView();
              if (file && view) {
                const replaceAt = replacingImage.current ? imageTarget.current?.pos : undefined;
                replacingImage.current = false;
                void insertImageFile(view, file, replaceAt);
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
              <ImageDescriptionDialog node={dialogImage.node} onClose={() => setDialog(null)} onApply={(alt, title) => {
                const view = editor.current?.getEditorRef()?.getActiveView();
                if (view) { view.dispatch(view.state.tr.setNodeMarkup(dialogImage.pos, undefined, { ...dialogImage.node.attrs, alt, title })); view.focus(); }
                setDialog(null);
              }} />
            )}
            {dialog === "symbol" && (
              <InsertSymbolDialog
                isOpen
                onClose={() => setDialog(null)}
                onInsert={(text) => {
                  const engine = editor.current?.getEditor();
                  const view = engine?.getView();
                  if (view && engine) {
                    const end = view.state.selection.from + text.length;
                    const inserted = engine.replaceCanonicalStoryText({
                      view,
                      story: "main",
                      intent: {
                        from: view.state.selection.from,
                        to: view.state.selection.to,
                        text,
                      },
                    });
                    setDialog(null);
                    requestAnimationFrame(() => {
                      if (inserted && !view.isDestroyed) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
                      editor.current?.focus();
                    });
                  } else setDialog(null);
                }}
              />
            )}
            {dialog === "page" && (
              <PageSetupDialog
                currentProps={section}
                multiSection={(model?.package.document.sections?.length ?? 0) > 1}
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
