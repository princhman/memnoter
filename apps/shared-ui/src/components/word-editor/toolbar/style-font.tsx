import { wordStyleKeys } from "../shortcuts";
import { Heading, Pilcrow, Type } from "lucide-react";
import { useState, useMemo } from "react";
import type { Command } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { resolveFontFamily, resolveThemeFont } from "@stll/folio-core/utils/fontResolver";
import { Menu, MenuItem, useWordModel, SubMenu, type WordControlsProps } from "./shared";

export function StyleFontControls({
  editor,
  selection,
  disabled,
  run,
  controls,
}: Pick<WordControlsProps, "editor" | "selection" | "disabled"> & {
  run: (command: Command) => void;
  controls: "style" | "font" | "font-menu";
}) {
  const state = editor.current?.getEditor()?.getState();
  const resolver = state ? commands.getDocumentStyleResolver(state) : undefined;
  const styles = useMemo(() => resolver?.getParagraphStyles() ?? [], [resolver]);
  const builtIn = state && commands.getDocumentBuiltInStyles(state);
  const styleIds = wordStyleKeys.map((_, level) => level
    ? builtIn?.styleIdForHeadingLevel(level - 1) ?? `Heading${level}`
    : builtIn?.styleIdForBuiltInName("Normal") ?? "Normal");
  const defaultStyle = resolver?.getDefaultParagraphStyle();
  const selectedStyles = new Set<string>();
  if (state) state.doc.nodesBetween(state.selection.from, state.selection.to, node => {
    if (node.type.name !== "paragraph") return;
    selectedStyles.add(typeof node.attrs.styleId === "string" ? node.attrs.styleId : defaultStyle?.styleId ?? "Normal");
  });
  const styleId = selection?.styleId ?? defaultStyle?.styleId;
  const inheritedFont = resolver?.resolveParagraphStyle(styleId).runFormatting?.fontFamily;
  const font = selection?.textFormatting.fontFamily ?? inheritedFont;
  const themeRef = font?.asciiTheme ?? font?.hAnsiTheme;
  const theme = useWordModel(editor)?.package.theme?.fontScheme;
  const fontName = (themeRef ? resolveThemeFont(themeRef, theme) : null) ?? font?.ascii ?? font?.hAnsi ?? "Times New Roman";
  const styleName = styleId ? resolver?.getStyle(styleId)?.name ?? styleId.replace(/Heading\s*(\d)/i, "Heading $1") : undefined;
  const name = selectedStyles.size > 1 ? "Style" : !styleName || styleName === "Normal" ? "Normal text" : styleName;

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
  const fontItems = <FontItems fonts={fonts} current={fontName} choose={font => run(commands.setFontFamily(font))} />;
  return (
    <>
      {controls === "style" && <Menu ariaLabel="Paragraph style" label={name} width={116} disabled={disabled}>
        {styles.map((style) => {
          const formatting = resolver?.resolveParagraphStyle(style.styleId).runFormatting;
          return (
            <MenuItem
              key={style.styleId}
              hint={wordStyleKeys[styleIds.indexOf(style.styleId)]}
              icon={styleIds.indexOf(style.styleId) > 0 || /^heading\s*[1-9]/i.test(style.styleId) ? Heading : Pilcrow}
              label={style.name === "Normal" || !style.name && style.styleId === "Normal" ? "Normal text" : style.name ?? style.styleId.replace(/Heading(\d)/, "Heading $1")}
              checked={selectedStyles.size <= 1 && styleId === style.styleId}
              action={() => run(commands.applyStyle(style.styleId))}
              style={{
                fontFamily: formatting?.fontFamily?.ascii
                  ? resolveFontFamily(formatting.fontFamily.ascii).cssFallback
                  : undefined,
                fontWeight: formatting?.bold ? 600 : 400,
                fontStyle: formatting?.italic ? "italic" : "normal",
              }}
            />
          );
        })}
      </Menu>}
      {controls === "font" && <Menu ariaLabel="Font" label={fontName} width={132} disabled={disabled}>{fontItems}</Menu>}
      {controls === "font-menu" && <SubMenu label="Font" icon={Type} value={fontName}>{fontItems}</SubMenu>}
    </>
  );
}

// Keep the search local to the open popup, including the compact Font submenu.
function FontItems({ fonts, current, choose }: { fonts: string[]; current: string; choose: (font: string) => void }) {
  const [query, setQuery] = useState("");
  const matches = fonts.filter(font => font.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="sticky top-0 z-10 bg-popover p-1">
      <input autoFocus aria-label="Search fonts" placeholder="Search fonts"
        className="h-7 w-44 max-w-full rounded bg-muted px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={query} onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}
        onChange={event => setQuery(event.target.value)} />
    </div>
    {matches.length === 0 && <p role="status" className="px-2 py-1 text-sm text-muted-foreground">No matching fonts</p>}
    {matches.map(font => <MenuItem icon={Type} key={font} label={font} checked={current === font}
      action={() => choose(font)} style={{ fontFamily: resolveFontFamily(font).cssFallback }} />)}
  </>;
}
