import { useState, useMemo } from "react";
import type { Command } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { resolveFontFamily } from "@stll/folio-core/utils/fontResolver";
import { Menu, MenuItem, type WordControlsProps } from "./shared";

export function StyleFontControls({
  editor,
  selection,
  disabled,
  run,
}: Pick<WordControlsProps, "editor" | "selection" | "disabled"> & {
  run: (command: Command) => void;
}) {
  const [query, setQuery] = useState("");
  const state = editor.current?.getEditor()?.getState();
  const resolver = state ? commands.getDocumentStyleResolver(state) : undefined;
  const styles = useMemo(() => resolver?.getParagraphStyles() ?? [], [resolver]);
  const name = selection?.styleId
    ? (resolver?.getStyle(selection.styleId)?.name ?? selection.styleId.replace(/Heading\s*(\d)/i, "Heading $1"))
    : "Style";
  const fonts = useMemo(() => {
    const used = new Set<string>();
    state?.doc.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === "fontFamily" && typeof mark.attrs.ascii === "string") used.add(mark.attrs.ascii);
      }
    });
    for (const style of styles) {
      const family = style.rPr?.fontFamily?.ascii;
      if (family) used.add(family);
    }
    const packaged = [
      "Arial",
      "Calibri",
      "Cambria",
      "Times New Roman",
      "Courier New",
      "Georgia",
      "Verdana",
      "Aptos",
      "Aptos Display",
      "Segoe UI",
      "Dubai",
    ];
    return [...used, ...packaged.filter((font) => !used.has(font))];
  }, [resolver]);
  return (
    <>
      <Menu ariaLabel="Paragraph style" label={name} width={112} disabled={disabled}>
        {styles.map((style) => {
          const formatting = resolver?.resolveParagraphStyle(style.styleId).runFormatting;
          return (
            <MenuItem
              key={style.styleId}
              label={style.name ?? style.styleId.replace(/Heading(\d)/, "Heading $1")}
              checked={selection?.styleId === style.styleId}
              action={() => run(commands.applyStyle(style.styleId))}
              style={{
                fontFamily: formatting?.fontFamily?.ascii
                  ? resolveFontFamily(formatting.fontFamily.ascii).cssFallback
                  : undefined,
                fontSize: formatting?.fontSize ? Math.min(24, formatting.fontSize / 2) : undefined,
                fontWeight: formatting?.bold ? 600 : 400,
                fontStyle: formatting?.italic ? "italic" : "normal",
              }}
            />
          );
        })}
      </Menu>
      <Menu
        ariaLabel="Font"
        label={selection?.textFormatting.fontFamily?.ascii ?? "Arial"}
        width={112}
        disabled={disabled}
      >
        <input
          autoFocus
          aria-label="Search fonts"
          placeholder="Search fonts"
          className="m-1 h-7 w-44 rounded bg-muted px-2 text-sm outline-none"
          value={query}
          onKeyDown={(event) => event.stopPropagation()}
          onChange={(event) => setQuery(event.target.value)}
        />
        {fonts
          .filter((font) => font.toLowerCase().includes(query.toLowerCase()))
          .map((font) => (
            <MenuItem
              key={font}
              label={font}
              action={() => run(commands.setFontFamily(font))}
              checked={selection?.textFormatting.fontFamily?.ascii === font}
              style={{ fontFamily: resolveFontFamily(font).cssFallback }}
            />
          ))}
      </Menu>
    </>
  );
}
