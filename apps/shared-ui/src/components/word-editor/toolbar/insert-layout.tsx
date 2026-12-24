import { captionAction } from "../caption";
import { wordKeys } from "../shortcuts";
import {
  ArrowDownToLine, BookOpenText, CalendarDays, Subtitles, Columns2, Columns3, File, FilePlus,
  Files, FileText, Hash, Image, Link, ListTree, Maximize2, MessageSquare, Minimize2, Minus,
  Omega, PanelBottom, Pencil, PanelTop, RectangleHorizontal, RectangleVertical, RefreshCw,
  RotateCw, Scan, SeparatorHorizontal, Settings2, Split, Table2, type LucideIcon,
} from "lucide-react";
import { TableGrid } from "./pickers";
import type { ParagraphContent } from "@stll/folio-core/types/document";
import type { DeepReadonly } from "@stll/folio-core/types/documentModel";
import { updateTableOfContents } from "../table-of-contents";
import { caretSectionIndex } from "./section";
import { insertHorizontalLine } from "./horizontal-line";
import type { Command } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menu, MenuItem, useWordModel, SubMenu, type WordControlsProps } from "./shared";
export function insertWordNote(editor: WordControlsProps["editor"], run: (command: Command) => void, kind: "footnote" | "endnote") {
  const pkg = editor.current?.getEditor()?.getDocument()?.package;
  const notes = kind === "footnote" ? pkg?.footnotes : pkg?.endnotes;
  const id = Math.max(0, ...(notes ?? []).map(note => note.id)) + 1;
  run(kind === "footnote"
    ? commands.singletonManager.requireCommand("insertFootnote")(id)
    : commands.singletonManager.requireCommand("insertEndnote")(id));
}

export function InsertLayoutMenus({
  editor,
  disabled,
  onComment,
  run,
  openDialog,
  scope,
  setScope,
  collapsed,
  narrow,
  onLink,
  onImage,
  onDrawing,
  onCaption,
}: Pick<WordControlsProps, "editor" | "disabled" | "onComment"> & {
  run: (command: Command) => void;
  collapsed: boolean;
  narrow: boolean;
  onLink: () => void;
  onImage: () => void;
  onDrawing?: () => void;
  onCaption: () => void;
  scope: "all" | "section";
  setScope: (scope: "all" | "section") => void;
  openDialog: (dialog: "symbol" | "page") => void;
}) {
  const item = (label: string, icon: LucideIcon, action: () => void, hint?: string) => (
    <MenuItem key={label} label={label} icon={icon} action={action} hint={hint} disabled={disabled} />
  );
  const engine = editor.current?.getEditor();
  const sectionIndex = caretSectionIndex(editor);
  const apply = (patch: Parameters<NonNullable<typeof engine>["applyCanonicalSectionProperties"]>[0]) => {
    engine?.applyCanonicalSectionProperties(patch, scope === "all" ? "all" : sectionIndex);
    editor.current?.focus();
  };
  const orient = (orientation: "portrait" | "landscape") => {
    const engine = editor.current?.getEditor();
    const properties = engine?.getDocument()?.package.document.sections?.[sectionIndex]?.properties ?? engine?.getDocument()?.package.document.finalSectionProperties;
    const width = properties?.pageWidth ?? 11906;
    const height = properties?.pageHeight ?? 16838;
    apply({
      pageWidth: orientation === "landscape" ? Math.max(width, height) : Math.min(width, height),
      pageHeight: orientation === "landscape" ? Math.min(width, height) : Math.max(width, height),
      orientation,
    });
  };
  const model = useWordModel(editor);
  const properties = model?.package.document.sections?.[sectionIndex]?.properties ?? model?.package.document.finalSectionProperties;
  const multiSection = (model?.package.document.sections?.length ?? 0) > 1;
  const margins = [{name:"Normal", value:1440, icon: Scan}, {name:"Narrow",value:720, icon: Maximize2}, {name:"Wide",value:2880, icon: Minimize2}];
  const sizes = [{name:"A4",width:11906,height:16838}, {name:"Letter",width:12240,height:15840}, {name:"Legal",width:12240,height:20160}];
  const marginName = margins.find(p => [properties?.marginTop,properties?.marginBottom,properties?.marginLeft,properties?.marginRight].every(value => typeof value === "number" && Math.abs(value - p.value) <= 1))?.name ?? "Custom";
  const sizeName = sizes.find(p => Math.min(properties?.pageWidth ?? 11906,properties?.pageHeight ?? 16838) === p.width && Math.max(properties?.pageWidth ?? 11906,properties?.pageHeight ?? 16838) === p.height)?.name ?? "Custom";
  const columnCount = properties?.columns?.length || 1;
  const hasToc = (blocks: NonNullable<typeof model>["package"]["document"]["content"]): boolean => blocks.some(block => {
    if (block.type === "blockSdt" || block.type === "blockCustomXml") return hasToc(block.content);
    if (block.type === "table") return block.rows.some(row => row.cells.some(cell => hasToc(cell.content)));
    if (block.type !== "paragraph") return false;
    const containsToc = (items: readonly DeepReadonly<ParagraphContent>[]): boolean => items.some(item => {
      if (item.type === "complexField" && /^(?:TOC\b|PAGEREF\s+_Toc)/i.test(item.instruction.trim())) return true;
      if (item.type === "hyperlink" && item.anchor?.startsWith("_Toc")) return true;
      return item.type !== "run" && "content" in item && containsToc(item.content);
    });
    return containsToc(block.content);
  });
  const hasContents = hasToc(model?.package.document.content ?? []);
  const pageItems = <>
        {multiSection && <>
          <MenuItem label="Whole document" icon={Files} checked={scope === "all"} action={() => setScope("all")} />
          <MenuItem label="This section" icon={FileText} checked={scope === "section"} action={() => setScope("section")} />
          <DropdownMenuSeparator />
        </>}
        <SubMenu label="Margins" icon={Scan} value={marginName}>
          {margins.map(({name,value,icon}) => <MenuItem key={name} label={name} icon={icon} checked={name===marginName}
            action={() => apply({marginTop:value,marginBottom:value,marginLeft:value,marginRight:value})} />)}
        </SubMenu>
        <SubMenu label="Orientation" icon={RotateCw} value={properties?.orientation === "landscape" ? "Landscape" : "Portrait"}>
          <MenuItem label="Portrait" icon={RectangleVertical} checked={properties?.orientation !== "landscape"} action={() => orient("portrait")} />
          <MenuItem label="Landscape" icon={RectangleHorizontal} checked={properties?.orientation === "landscape"} action={() => orient("landscape")} />
        </SubMenu>
        <SubMenu label="Size" icon={Maximize2} value={sizeName}>
          {sizes.map(({name,width,height}) => <MenuItem key={name} label={name} icon={File} checked={name===sizeName}
            action={() => apply({pageWidth:properties?.orientation==="landscape"?height:width,pageHeight:properties?.orientation==="landscape"?width:height})} />)}
        </SubMenu>
        <SubMenu label="Columns" icon={Columns2} value={String(columnCount)}>
          {[RectangleVertical, Columns2, Columns3].map((icon, index) => {
            const count = index + 1;
            return <MenuItem key={count} icon={icon} label={`${count} column${count===1?"":"s"}`} checked={count===columnCount}
              action={() => apply({columns:Array.from({length:count},()=>({space:720}))})} />;
          })}
        </SubMenu>
        <DropdownMenuSeparator />
        {item("Page setup…", Settings2, () => openDialog("page"))}
      </>;
  return (
    <>
      <Menu label="Insert" disabled={disabled}>
        {collapsed && <>
          {item("Link", Link, onLink, wordKeys.link)}
          {item("Image", Image, onImage, wordKeys.image)}
          {onDrawing && item("Drawing", Pencil, onDrawing)}
          <SubMenu label="Table" icon={Table2}>
            <div className="p-2"><TableGrid insert={(rows, columns) => run(commands.insertTable(rows,columns))} /></div>
          </SubMenu>
          <DropdownMenuSeparator />
        </>}
        {!collapsed && onDrawing && <>{item("Drawing", Pencil, onDrawing)}<DropdownMenuSeparator /></>}
        {narrow && <><SubMenu label="Page" icon={File}>{pageItems}</SubMenu><DropdownMenuSeparator /></>}
        {item("Page break", SeparatorHorizontal, () => run(commands.insertPageBreak), wordKeys.pageBreak)}
        <SubMenu label="Section break" icon={Split}>
          {item("Next page", FilePlus, () => run(commands.singletonManager.requireCommand("insertSectionBreak")("nextPage")))}
          {item("Continuous", Split, () => run(commands.singletonManager.requireCommand("insertSectionBreak")("continuous")))}
        </SubMenu>
        {item("Horizontal line", Minus, () => run(insertHorizontalLine))}
        <DropdownMenuSeparator />
        {item("Header", PanelTop, () => editor.current?.editHeaderFooter("header", editor.current?.getCurrentPage()))}
        {item("Footer", PanelBottom, () => editor.current?.editHeaderFooter("footer", editor.current?.getCurrentPage()))}
        {item("Page number", Hash, () => {
          editor.current?.insertField({instruction:"PAGE",displayText:String(editor.current?.getCurrentPage() ?? 1)});
          editor.current?.focus();
        })}
        <DropdownMenuSeparator />
        {item("Footnote", ArrowDownToLine, () => insertWordNote(editor, run, "footnote"), wordKeys.footnote)}
        {item("Endnote", BookOpenText, () => insertWordNote(editor, run, "endnote"), wordKeys.endnote)}
        <MenuItem label="Caption" icon={Subtitles} action={() => onCaption()} hint={wordKeys.caption} disabled={disabled || !captionAction(editor.current)} />
        {item("Table of contents", ListTree, () => run(commands.generateTableOfContents({title:"Contents"})))}
        {hasContents && item("Update table of contents", RefreshCw, () => updateTableOfContents(editor.current))}
        <DropdownMenuSeparator />
        {item("Comment", MessageSquare, onComment, wordKeys.comment)}
        {item("Date", CalendarDays, () => {
          editor.current?.insertField({instruction:'DATE \\@ "dd MMMM yyyy"',displayText:new Intl.DateTimeFormat(undefined,{dateStyle:"long"}).format(new Date())});
          editor.current?.focus();
        })}
        {item("Symbol", Omega, () => openDialog("symbol"))}
      </Menu>
      {!narrow && <Menu label="Page" disabled={disabled}>{pageItems}</Menu>}
    </>
  );
}
