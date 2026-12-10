import { TableGrid } from "./pickers";
import type { ParagraphContent } from "@stll/folio-core/types/document";
import type { DeepReadonly } from "@stll/folio-core/types/documentModel";
import { updateTableOfContents } from "../table-of-contents";
import { caretSectionIndex } from "./section";
import { insertHorizontalLine } from "./horizontal-line";
import type { Command } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { Menu, MenuItem, useWordModel, MenuGap, SubMenu, type WordControlsProps } from "./shared";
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
}: Pick<WordControlsProps, "editor" | "disabled" | "onComment"> & {
  run: (command: Command) => void;
  collapsed: boolean;
  narrow: boolean;
  onLink: () => void;
  onImage: () => void;
  scope: "all" | "section";
  setScope: (scope: "all" | "section") => void;
  openDialog: (dialog: "symbol" | "page") => void;
}) {
  const item = (label: string, action: () => void) => (
    <MenuItem key={label} label={label} action={action} disabled={disabled} />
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
  const margins = [{name:"Normal", value:1440}, {name:"Narrow",value:720}, {name:"Wide",value:2880}];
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
          <MenuItem label="Whole document" checked={scope === "all"} action={() => setScope("all")} />
          <MenuItem label="This section" checked={scope === "section"} action={() => setScope("section")} />
          <MenuGap />
        </>}
        <SubMenu label="Margins" value={marginName}>
          {margins.map(({name,value}) => <MenuItem key={name} label={name} checked={name===marginName}
            action={() => apply({marginTop:value,marginBottom:value,marginLeft:value,marginRight:value})} />)}
        </SubMenu>
        <SubMenu label="Orientation" value={properties?.orientation === "landscape" ? "Landscape" : "Portrait"}>
          <MenuItem label="Portrait" checked={properties?.orientation !== "landscape"} action={() => orient("portrait")} />
          <MenuItem label="Landscape" checked={properties?.orientation === "landscape"} action={() => orient("landscape")} />
        </SubMenu>
        <SubMenu label="Size" value={sizeName}>
          {sizes.map(({name,width,height}) => <MenuItem key={name} label={name} checked={name===sizeName}
            action={() => apply({pageWidth:properties?.orientation==="landscape"?height:width,pageHeight:properties?.orientation==="landscape"?width:height})} />)}
        </SubMenu>
        <SubMenu label="Columns" value={String(columnCount)}>
          {[1,2,3].map(count => <MenuItem key={count} label={`${count} column${count===1?"":"s"}`} checked={count===columnCount}
            action={() => apply({columns:Array.from({length:count},()=>({space:720}))})} />)}
        </SubMenu>
        <MenuGap />
        {item("Page setup…", () => openDialog("page"))}
      </>;
  return (
    <>
      <Menu label="Insert" disabled={disabled}>
        {collapsed && <>
          {item("Link", onLink)}
          {item("Image", onImage)}
          <SubMenu label="Table">
            <div className="p-2"><TableGrid insert={(rows, columns) => run(commands.insertTable(rows,columns))} /></div>
          </SubMenu>
          <MenuGap />
        </>}
        {narrow && <><SubMenu label="Page">{pageItems}</SubMenu><MenuGap /></>}
        {item("Page break", () => run(commands.insertPageBreak))}
        <SubMenu label="Section break">
          {item("Next page", () => run(commands.singletonManager.requireCommand("insertSectionBreak")("nextPage")))}
          {item("Continuous", () => run(commands.singletonManager.requireCommand("insertSectionBreak")("continuous")))}
        </SubMenu>
        {item("Horizontal line", () => run(insertHorizontalLine))}
        <MenuGap />
        {item("Header", () => editor.current?.editHeaderFooter("header", editor.current?.getCurrentPage()))}
        {item("Footer", () => editor.current?.editHeaderFooter("footer", editor.current?.getCurrentPage()))}
        {item("Page number", () => {
          editor.current?.insertField({instruction:"PAGE",displayText:String(editor.current?.getCurrentPage() ?? 1)});
          editor.current?.focus();
        })}
        {item("Footnote", () => {
          const notes = model?.package.footnotes ?? [];
          run(commands.singletonManager.requireCommand("insertFootnote")(Math.max(0,...notes.map(note => note.id))+1));
        })}
        {item("Endnote", () => {
          const notes = model?.package.endnotes ?? [];
          run(commands.singletonManager.requireCommand("insertEndnote")(Math.max(0,...notes.map(note => note.id))+1));
        })}
        {item("Table of contents", () => run(commands.generateTableOfContents({title:"Contents"})))}
        {hasContents && item("Update table of contents", () => updateTableOfContents(editor.current))}
        <MenuGap />
        {item("Comment", onComment)}
        {item("Date", () => {
          editor.current?.insertField({instruction:'DATE \\@ "dd MMMM yyyy"',displayText:new Intl.DateTimeFormat(undefined,{dateStyle:"long"}).format(new Date())});
          editor.current?.focus();
        })}
        {item("Symbol", () => openDialog("symbol"))}
      </Menu>
      {!narrow && <Menu label="Page" disabled={disabled}>{pageItems}</Menu>}
    </>
  );
}
