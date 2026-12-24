import { selectedWordImage } from "../image-selection";
import { WordZoom } from "./document-controls";
import { toast } from "sonner";
import { Suspense, useRef, useState, useLayoutEffect, type ReactNode } from "react";
import { FolioUIProvider } from "@stll/folio-react";
import { InsertSymbolDialog } from "@stll/folio-react/dialogs";
import { setSpaceBefore, setSpaceAfter } from "@stll/folio-core/prosemirror/commands/paragraph";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";
import * as commands from "@stll/folio-core/prosemirror";
import { TextSelection, type Command } from "@tiptap/pm/state";
import {
  Keyboard,
  ChevronDown,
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
import { IS_IOS } from "@/lib/platform";
import { formatKeys } from "@/lib/shortcuts";
import { useWordShortcuts, wordKeys, wordStyleKeys } from "../shortcuts";
import { isWriteAdmitted } from "@/lib/write-lifecycle";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menu, MenuItem, useWordModel, SubMenu, WordFocus, type WordControlsProps } from "./shared";
import { ColourPicker, TablePicker } from "./pickers";
import { InlineCaption, captionAction, captionTarget, useWordCaptions } from "../caption";
import { WordContextMenu } from "../context-menu";
import { WordLinkMenu } from "../link-menu";
import { ContextTools } from "./context-tools";
import { insertImageFiles } from "../insert-image";
import { useDrawPicture } from "@/components/document-drawing";
import { insertWordDrawing } from "../drawing";
import { captureSymbolTarget } from "../story-edit";
import { ImageDescriptionDialog } from "./image-description";
import { ImageSizeDialog } from "./image-size";
import { caretSectionIndex } from "./section";
import { PageSetupDialog } from "./page-setup";
import { InsertLayoutMenus, insertWordNote } from "./insert-layout";
import { checklist, ListPresets } from "./list-presets";
import { StyleFontControls } from "./style-font";

export function WordToolbar(props: WordControlsProps & { leading?: ReactNode; setZoomInMenu: (value: boolean) => void }) {
  const { editor, selection, mode, disabled, onComment, ready, findNavigation, canUndo, canRedo } = props;
  const [dialog, setDialog] = useState<"link" | "page" | "symbol" | "image" | "image-size" | null>(null);
  const symbolTarget = useRef<ReturnType<typeof captureSymbolTarget>>(null);
  const [sectionScope, setSectionScope] = useState<"all" | "section">("all");
  const imageInput = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const zoomInMenu = IS_IOS || width < 980;
  const { setZoomInMenu } = props;
  useLayoutEffect(() => setZoomInMenu(zoomInMenu), [zoomInMenu, setZoomInMenu]);
  const [collapse, setCollapse] = useState(0);
  useLayoutEffect(() => {
    const element = row.current;
    if (IS_IOS || !element) return;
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
    if (IS_IOS || !element) return;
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
  const [caption, setCaption] = useState<ReturnType<typeof captionTarget>>(null);
  const captionFocus = useRef(false);
  const setCaptionEditor = (target: ReturnType<typeof captionTarget>) => {
    captionFocus.current = !!target;
    setCaption(target);
  };
  const openCaption = (tablePos?: number) => {
    if (readonly) return;
    const target = captionTarget(editor.current, tablePos);
    if (target) setCaptionEditor(target);
  };
  useWordCaptions(editor, ready, readonly, setCaptionEditor);
  useLayoutEffect(() => { if (readonly || !ready) setCaptionEditor(null); }, [readonly, ready]);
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
  // Read the active view when the menu command runs. React's last selection
  // can still refer to the document before an undo or a switch to a header.
  const selectedImage = () => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    const selection = selectedWordImage(view?.state.selection);
    return view && selection ? { view, pos: selection.from, node: selection.node } : null;
  };
  const replacingImage = useRef(false);
  const imageTarget = useRef<ReturnType<typeof selectedImage>>(null);
  const openImage = () => { replacingImage.current = false; imageTarget.current = null; imageInput.current?.click(); };
  const draw = useDrawPicture();
  // The drawing sheet takes focus; the picture goes where the caret was.
  const openDrawing = draw ? async () => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    if (!view) return;
    const { from, to } = view.state.selection;
    const file = await draw();
    if (!file || view.isDestroyed) return;
    const size = view.state.doc.content.size;
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(from, size), Math.min(to, size))));
    await insertWordDrawing(view, file);
  } : undefined;
  const withImage = (action: "replace" | "image" | "image-size") => {
    imageTarget.current = selectedImage();
    if (!imageTarget.current) { toast.error("Select the image again."); return; }
    if (action === "replace") { replacingImage.current = true; imageInput.current?.click(); }
    else setDialog(action);
  };
  const replaceImage = () => withImage("replace");
  const imageProperties = () => withImage("image");
  const imageSize = () => withImage("image-size");
  const dialogImage = imageTarget.current;
  const validImage = ({ view, pos, node }: NonNullable<ReturnType<typeof selectedImage>>) =>
    !view.isDestroyed && view.editable && !readonly && isWriteAdmitted() &&
    pos <= view.state.doc.content.size && view.state.doc.nodeAt(pos)?.eq(node);
  const updateImage = (attrs: { width: number; height: number } | { alt: string; title: string }) => {
    setDialog(null);
    if (!dialogImage) return;
    const { view, pos, node } = dialogImage;
    if (!validImage(dialogImage)) {
      toast.error("The document changed. Select the image again.");
      return;
    }
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
    view.focus();
  };
  const size = (selection?.textFormatting.fontSize ?? 24) / 2;
  const model = useWordModel(editor);
  const sectionIndex = caretSectionIndex(editor);
  const section =
    model?.package.document.sections?.[sectionIndex]?.properties ?? model?.package.document.finalSectionProperties;
  const tool = (label: string, icon: ReactNode, command: Command, active?: boolean, hint?: string) => (
    <ToolButton
      key={label}
      label={label}
      hint={hint ? formatKeys(hint) : undefined}
      className="size-7 shrink-0"
      pressed={active}
      disabled={disabled || mode === "viewing"}
      onClick={() => run(command)}
    >
      {icon}
    </ToolButton>
  );

  const changeFontSize = (delta: number) => run(commands.setFontSize(Math.max(1, Math.min(400, size + delta)) * 2));
  const applyStyle = (level: number) => {
    const state = editor.current?.getEditorRef()?.getActiveView()?.state;
    if (!state) return;
    const index = commands.getDocumentBuiltInStyles(state);
    const id = level ? index.styleIdForHeadingLevel(level - 1) : index.styleIdForBuiltInName("Normal");
    run(commands.applyStyle(id ?? (level ? `Heading${level}` : "Normal")));
  };
  const editAction = (id: keyof typeof wordKeys, title: string, run: () => void, available = true, repeatable = false) =>
    ({ id, title, keys: wordKeys[id], run, available: available && !readonly, repeatable });
  useWordShortcuts(editor, ready, [
    { ...editAction("undo", "Undo", () => editor.current?.undo(), canUndo), folioBinding: true },
    { ...editAction("redo", "Redo", () => editor.current?.redo(), canRedo), folioBinding: true },
    editAction("pastePlain", "Paste as plain text", () => {
      const view = editor.current?.getEditorRef()?.getActiveView();
      void navigator.clipboard.readText().then(text => {
        if (text && view && !view.isDestroyed && view.editable && !view.composing && view.hasFocus() &&
            isWriteAdmitted() && editor.current?.getEditorRef()?.getActiveView() === view) view.pasteText(text);
      }).catch(() => toast.error("Could not read clipboard"));
    }),
    editAction("bold", "Bold", () => run(commands.toggleBold)),
    editAction("italic", "Italic", () => run(commands.toggleItalic)),
    editAction("underline", "Underline", () => run(commands.toggleUnderline)),
    editAction("strike", "Strikethrough", () => run(commands.toggleStrike)),
    editAction("subscript", "Subscript", () => run(commands.toggleSubscript)),
    editAction("superscript", "Superscript", () => run(commands.toggleSuperscript)),
    editAction("clearFormatting", "Clear formatting", () => run(commands.clearFormatting)),
    editAction("link", "Link", openLink),
    editAction("bullets", "Bullets", () => run(commands.toggleBulletList)),
    editAction("numbering", "Numbering", () => run(commands.toggleNumberedList)),
    editAction("checklist", "Checklist", () => run(checklist())),
    editAction("alignLeft", "Align left", () => run(commands.alignLeft)),
    editAction("alignCenter", "Align centre", () => run(commands.alignCenter)),
    editAction("alignRight", "Align right", () => run(commands.alignRight)),
    editAction("alignJustify", "Justify", () => run(commands.alignJustify)),
    editAction("indentMore", "Indent more", () => run(commands.increaseIndent()), true, true),
    editAction("indentLess", "Indent less", () => run(commands.decreaseIndent()), true, true),
    editAction("fontLarger", "Increase font size", () => changeFontSize(1), size < 400, true),
    editAction("fontSmaller", "Decrease font size", () => changeFontSize(-1), size > 1, true),
    editAction("image", "Insert image", openImage),
    editAction("table", "Insert table (3 × 3)", () => run(commands.insertTable(3, 3))),
    editAction("caption", "Insert caption…", () => openCaption(), !readonly && !!captionAction(editor.current)),
    editAction("pageBreak", "Page break", () => run(commands.insertPageBreak)),
    editAction("footnote", "Footnote", () => insertWordNote(editor, run, "footnote")),
    editAction("endnote", "Endnote", () => insertWordNote(editor, run, "endnote")),
    editAction("comment", "Comment", onComment),
    { id: "find", title: "Find in document", keys: wordKeys.find, readOnly: true, run: () => editor.current?.openFind() },
    editAction("replace", "Find and replace in document", () => editor.current?.openReplace()),
    { id: "nextMatch", title: "Next match", keys: wordKeys.nextMatch, readOnly: true, available: findNavigation.hasMatches, run: findNavigation.next },
    { id: "previousMatch", title: "Previous match", keys: wordKeys.previousMatch, readOnly: true, available: findNavigation.hasMatches, run: findNavigation.previous },
    ...wordStyleKeys.map((keys, level) => ({
      id: `style.${level}`, title: level ? `Heading ${level}` : "Normal text", keys,
      run: () => applyStyle(level), available: !readonly,
    })),
  ]);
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
                  ["Left", "left", commands.alignLeft, AlignLeft, wordKeys.alignLeft],
                  ["Centre", "center", commands.alignCenter, AlignCenter, wordKeys.alignCenter],
                  ["Right", "right", commands.alignRight, AlignRight, wordKeys.alignRight],
                  ["Justify", "both", commands.alignJustify, AlignJustify, wordKeys.alignJustify],
                ] as const).map(([label, value, command, icon, hint]) => (
                  <MenuItem key={label} label={label} icon={icon} hint={hint} action={() => run(command)}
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
                <MenuItem label="Indent less" hint={wordKeys.indentLess} icon={IndentDecrease} action={() => run(commands.decreaseIndent())} />
                <MenuItem label="Indent more" hint={wordKeys.indentMore} icon={IndentIncrease} action={() => run(commands.increaseIndent())} /></>;
  const sizeItems = <>
    <MenuItem label="Increase font size" hint={wordKeys.fontLarger} icon={AArrowUp} disabled={size >= 400} action={() => changeFontSize(1)} />
    <MenuItem label="Decrease font size" hint={wordKeys.fontSmaller} icon={AArrowDown} disabled={size <= 1} action={() => changeFontSize(-1)} />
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
    <MenuItem label="Strikethrough" hint={wordKeys.strike} icon={Strikethrough} checked={selection?.textFormatting.strike} action={() => run(commands.toggleStrike)} />
    <MenuItem label="Subscript" hint={wordKeys.subscript} icon={Subscript} checked={selection?.textFormatting.vertAlign === "subscript"} action={() => run(commands.toggleSubscript)} />
    <MenuItem label="Superscript" hint={wordKeys.superscript} icon={Superscript} checked={selection?.textFormatting.vertAlign === "superscript"} action={() => run(commands.toggleSuperscript)} />
    <MenuItem label="Clear formatting" hint={wordKeys.clearFormatting} icon={RemoveFormatting} action={() => run(commands.clearFormatting)} />
  </>;
  const paragraphStyle = <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} controls="style" />;
  const fontTools = (<div className="word-tool-group">
    {!IS_IOS && paragraphStyle}
    {!compactFont && <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} controls="font" />}
    {!compactSize && <Menu label={String(size)} ariaLabel="Font size" width={36} disabled={readonly} chevron={false}>{sizeItems}</Menu>}
  </div>);
  return (
    <WordFocus value={() => captionFocus.current ? false : editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}>
      <FolioUIProvider components={folioComponents}>
        <div className="relative shrink-0 min-w-0">
          <div
            ref={row}
            role="toolbar"
            aria-label="Document formatting"
            className="word-formatting-toolbar flex flex-nowrap items-center bg-background px-2 py-1"
            onMouseDown={(event) => {
              if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
            }}
          >
            {props.leading && <div className="word-tool-group whitespace-nowrap">{props.leading}</div>}
            {IS_IOS ? <div className="word-tool-group">{paragraphStyle}</div> : fontTools}
            <div className="word-tool-group">
              {tool("Bold", <Bold />, commands.toggleBold, selection?.textFormatting.bold, wordKeys.bold)}
              {tool("Italic", <Italic />, commands.toggleItalic, selection?.textFormatting.italic, wordKeys.italic)}
              {tool("Underline", <Underline />, commands.toggleUnderline, !!selection?.textFormatting.underline, wordKeys.underline)}
              {!compactFormatting && colourTools}
              {!narrow && <Menu label="More formatting" icon={<CaseSensitive className="size-4" />} chevron={false} disabled={readonly}>
                {compactFormatting && <div className="flex gap-1 px-1">{colourTools}</div>}
                {formattingItems}
              </Menu>}
            </div>
            {IS_IOS && fontTools}
            <div className="word-tool-group">
              {tool("Bullets", <List />, commands.toggleBulletList, selection?.listState.type === "bullet", wordKeys.bullets)}
              {tool("Numbering", <ListOrdered />, commands.toggleNumberedList, selection?.listState.type === "numbered", wordKeys.numbering)}
              <ListPresets disabled={readonly} run={run} state={state ?? undefined} />
              {!narrow && <Menu label="Align" disabled={readonly} icon={<AlignmentIcon className="size-4" />}>{alignmentItems}</Menu>}
              {!compactSpacing && <Menu label="Spacing" disabled={readonly} icon={<AlignVerticalSpaceAround className="size-4" />}>{spacingItems}</Menu>}
            </div>
            <div className="word-tool-group">
              {!compactInsert && <>
                <ToolButton label="Link" hint={formatKeys(wordKeys.link)} disabled={readonly} onClick={openLink}><Link /></ToolButton>
                <ToolButton label="Image" hint={formatKeys(wordKeys.image)} disabled={readonly} onClick={openImage}><Image /></ToolButton>
                <TablePicker disabled={readonly} icon={<Table className="size-4" />} insert={(rows, columns) => run(commands.insertTable(rows, columns))} />
              </>}
              <InsertLayoutMenus editor={editor} disabled={readonly} onComment={onComment} run={run}
                openDialog={next => {
                  if (next === "symbol") symbolTarget.current = captureSymbolTarget(editor);
                  setDialog(next);
                }} onCaption={openCaption} scope={sectionScope} setScope={setSectionScope}
                collapsed={compactInsert} narrow={narrow} onLink={openLink} onImage={openImage} onDrawing={openDrawing && (() => { void openDrawing(); })} />
              {compactSpacing && <Menu label="More tools" icon={<MoreHorizontal className="size-4" />} chevron={false} disabled={readonly}>
                {compactFont && <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} controls="font-menu" />}
                {compactSize && <SubMenu label="Font size" icon={Type} value={String(size)}>{sizeItems}</SubMenu>}
                {narrow && <SubMenu label="More formatting" icon={CaseSensitive}><div className="flex gap-1 px-1">{colourTools}</div>{formattingItems}</SubMenu>}
                {(compactFont || compactSize || narrow) && <DropdownMenuSeparator />}
                {narrow && <SubMenu label="Align" icon={AlignmentIcon}>{alignmentItems}</SubMenu>}
                <SubMenu label="Spacing" icon={AlignVerticalSpaceAround}>{spacingItems}</SubMenu>
              </Menu>}
            </div>
            {!zoomInMenu && <div className="ml-auto flex shrink-0 items-center gap-1">
              <WordZoom zoom={props.zoom} onZoom={props.onZoom} />
            </div>}
          </div>
          {IS_IOS && <button
            type="button"
            aria-label="Hide keyboard"
            className="word-hide-keyboard"
            onMouseDown={event => event.preventDefault()}
            onClick={event => {
              const field = document.activeElement;
              if (field instanceof HTMLElement && event.currentTarget.closest(".word-editor")?.contains(field)) field.blur();
            }}
          >
            <Keyboard size={20} />
            <ChevronDown size={14} />
          </button>}
          <WordContextMenu applyStyle={applyStyle} onCaption={openCaption} editor={editor} selection={selection} disabled={readonly} run={run} onImage={openImage} onLink={openLink} onComment={onComment} onReplaceImage={replaceImage} onImageSize={imageSize} onImageProperties={imageProperties} />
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
          {caption && !readonly && <InlineCaption instance={editor.current} target={caption} close={() => setCaptionEditor(null)} />}
          <input
            ref={imageInput}
            hidden
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              const target = replacingImage.current ? imageTarget.current : null;
              replacingImage.current = false;
              event.target.value = "";
              if (!file) return;
              if (target && !validImage(target)) {
                toast.error("The document changed. Select the image again.");
                return;
              }
              const view = target?.view ?? editor.current?.getEditorRef()?.getActiveView();
              if (view) void insertImageFiles(view, [file], target?.pos);
            }}
          />
          <Suspense fallback={null}>
            {dialog === "image-size" && dialogImage && (
              <ImageSizeDialog
                node={dialogImage.node}
                onClose={() => setDialog(null)}
                onApply={(width, height) => updateImage({ width, height })}
              />
            )}
            {dialog === "image" && dialogImage && (
              <ImageDescriptionDialog node={dialogImage.node} onClose={() => setDialog(null)}
                onApply={(alt, title) => updateImage({ alt, title })} />
            )}
            {dialog === "symbol" && (
              <InsertSymbolDialog
                isOpen
                onClose={() => { symbolTarget.current = null; setDialog(null); }}
                onInsert={(text) => {
                  const inserted = !readonly && isWriteAdmitted() && symbolTarget.current?.(text);
                  symbolTarget.current = null;
                  setDialog(null);
                  if (!inserted) { toast.error("Could not insert symbol"); return; }
                  const { view, end } = inserted;
                  requestAnimationFrame(() => {
                    if (view.isDestroyed) return;
                    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
                    view.focus();
                  });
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
