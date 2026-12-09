import type { Command } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { Menu, MenuItem, type WordControlsProps } from "./shared";
export function InsertLayoutMenus({
  editor,
  disabled,
  ruler,
  setRuler,
  onComment,
  run,
  openDialog,
}: Pick<WordControlsProps, "editor" | "disabled" | "ruler" | "setRuler" | "onComment"> & {
  run: (command: Command) => void;
  openDialog: (dialog: "symbol" | "page") => void;
}) {
  const item = (label: string, action: () => void) => (
    <MenuItem key={label} label={label} action={action} disabled={disabled} />
  );
  const orient = (orientation: "portrait" | "landscape") => {
    const engine = editor.current?.getEditor();
    const properties = engine?.getDocument()?.package.document.finalSectionProperties;
    const width = properties?.pageWidth ?? 11906;
    const height = properties?.pageHeight ?? 16838;
    engine?.applyCanonicalSectionProperties({
      pageWidth: orientation === "landscape" ? Math.max(width, height) : Math.min(width, height),
      pageHeight: orientation === "landscape" ? Math.min(width, height) : Math.max(width, height),
      orientation,
    });
  };
  const setDialog = openDialog;
  return (
    <>
      {" "}
      <Menu label="Insert" disabled={disabled}>
        {item("Page break", () => run(commands.insertPageBreak))}
        {item("Section break (next page)", () =>
          run(commands.singletonManager.requireCommand("insertSectionBreak")("nextPage")),
        )}
        {item("Section break (continuous)", () =>
          run(commands.singletonManager.requireCommand("insertSectionBreak")("continuous")),
        )}
        {item("Footnote", () => {
          const notes = editor.current?.getEditor()?.getDocument()?.package.footnotes ?? [];
          run(
            commands.singletonManager.requireCommand("insertFootnote")(
              Math.max(0, ...notes.map((note) => note.id)) + 1,
            ),
          );
        })}
        {item("Endnote", () => {
          const notes = editor.current?.getEditor()?.getDocument()?.package.endnotes ?? [];
          run(
            commands.singletonManager.requireCommand("insertEndnote")(Math.max(0, ...notes.map((note) => note.id)) + 1),
          );
        })}
        {item("Page number", () => {
          editor.current?.insertField({
            instruction: "PAGE",
            displayText: String(editor.current?.getCurrentPage() ?? 1),
          });
          editor.current?.focus();
        })}
        {item("Symbol", () => setDialog("symbol"))}
        {item("Table of contents", () => run(commands.generateTableOfContents({ title: "Contents" })))}
        {item("Header", () => editor.current?.editHeaderFooter("header", editor.current?.getCurrentPage()))}
        {item("Footer", () => editor.current?.editHeaderFooter("footer", editor.current?.getCurrentPage()))}
        {item("Comment", onComment)}
        {item("Date", () => {
          editor.current?.insertField({
            instruction: 'DATE \\@ "dd MMMM yyyy"',
            displayText: new Intl.DateTimeFormat(undefined, {
              dateStyle: "long",
            }).format(new Date()),
          });
          editor.current?.focus();
        })}
      </Menu>
      <Menu label="Layout" disabled={disabled}>
        {item("Page setup", () => setDialog("page"))}
        {item("Portrait", () => orient("portrait"))}
        {item("Landscape", () => orient("landscape"))}
        {[
          ["A4", 11906, 16838],
          ["Letter", 12240, 15840],
          ["Legal", 12240, 20160],
        ].map(([name, width, height]) =>
          typeof name === "string" && typeof width === "number" && typeof height === "number"
            ? item(name, () =>
                editor.current?.getEditor()?.applyCanonicalSectionProperties({
                  pageWidth: width,
                  pageHeight: height,
                }),
              )
            : null,
        )}
        {[
          ["Normal", 1440],
          ["Narrow", 720],
          ["Wide", 2880],
        ].map(([name, margin]) =>
          typeof name === "string" && typeof margin === "number"
            ? item(`${name} margins`, () =>
                editor.current?.getEditor()?.applyCanonicalSectionProperties({
                  marginTop: margin,
                  marginBottom: margin,
                  marginLeft: margin,
                  marginRight: margin,
                }),
              )
            : null,
        )}
        {[1, 2, 3].map((count) =>
          item(`${count} column${count === 1 ? "" : "s"}`, () =>
            editor.current?.getEditor()?.applyCanonicalSectionProperties({
              columns: Array.from({ length: count }, () => ({
                space: 720,
              })),
            }),
          ),
        )}
        {item(ruler ? "Hide ruler" : "Show ruler", () => setRuler(!ruler))}
      </Menu>
    </>
  );
}
