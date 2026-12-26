import MarkdownIt, { type Token } from "markdown-it";
import type { JSONContent } from "@tiptap/core";
import { imageLayout, readLayout, restoreTableLayout } from "./markdown-layout";

type References = NonNullable<Parameters<typeof md.block.parse>[2]>["references"];
type Mark = NonNullable<JSONContent["marks"]>[number];
const text = (value: string, marks: Mark[] = []): JSONContent => ({ type: "text", text: value, ...(marks.length ? { marks: [...new Map(marks.map(mark => [mark.type, mark])).values()] } : {}) });
const paragraph = (content: JSONContent[] = []): JSONContent => ({ type: "paragraph", content });
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
const fileMarkdown = new MarkdownIt({ html: true, linkify: false, typographer: false });
// The file owns URL spelling. The image view resolves a separate display URL.
fileMarkdown.normalizeLink = value => value;
const rawBlock = (value: string): JSONContent => ({ type: "markdownSource", content: value ? [text(value)] : [] });
// Link definitions leave no token. Keep one inside a list or quote as source,
// or it would vanish when that block is regenerated.
{
  const { ruler } = fileMarkdown.block;
  const all = [...ruler.getRules("")];
  ruler.disable("reference");
  const others = ruler.getRules("");
  const reference = all.find(rule => !others.includes(rule))!;
  ruler.enable("reference");
  ruler.at("reference", (state, start, end, silent) => {
    if (!reference(state, start, end, silent)) return false;
    if (state.level > 0 && !silent) {
      const token = state.push("markdown_reference", "", 0);
      token.content = state.getLines(start, state.line, state.blkIndent, false).trimEnd();
      token.map = [start, state.line];
    }
    return true;
  });
}
const rawInline = (source: string): JSONContent => ({ type: "markdownLiteral", attrs: { source } });

// Ask the block parser for code ranges instead of rewriting their contents.
// Inline code/math alternatives similarly shield their raw source from comments.
function stripMetadata(source: string) {
  source = source.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, "");
  const lines = source.split("\n");
  const offsets = [0];
  for (const line of lines) offsets.push(offsets[offsets.length - 1] + line.length + 1);
  const ranges = new Map<number, number>();
  for (const token of md.parse(source, {})) {
    if (["fence", "code_block", "obsidian_math_block"].includes(token.type) && token.map) {
      ranges.set(offsets[token.map[0]], Math.min(source.length, offsets[token.map[1]]));
    }
  }
  let result = "";
  for (let pos = 0; pos < source.length;) {
    const end = ranges.get(pos);
    if (end !== undefined) { result += source.slice(pos, end); pos = end; continue; }
    if (source.startsWith("%%", pos)) {
      const close = source.indexOf("%%", pos + 2);
      if (close !== -1) { pos = close + 2; continue; }
    }
    const literal = /[`$]/.test(source[pos]) && /^(?:(`+)[\s\S]*?\1(?!`)|\$\$[\s\S]*?\$\$|\$[^\n$]+\$)/.exec(source.slice(pos));
    if (literal) { result += literal[0]; pos += literal[0].length; }
    else { result += source[pos]; pos++; }
  }
  return result;
}

for (const parser of [md, fileMarkdown]) {
  parser.block.ruler.before("fence", "obsidian_math", (state, start, end, silent) => {
    const line = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
    const first = line(start);
    if (!first.startsWith("$$")) return false;
    let last = start;
    let value = first.slice(2);
    if (!value.trimEnd().endsWith("$$")) {
      while (++last < end && !line(last).trimEnd().endsWith("$$")) { /* find closing delimiter */ }
      if (last >= end) return false;
      value = [value, ...Array.from({ length: last - start }, (_, i) => line(start + i + 1))].join("\n");
    }
    if (!value.trimEnd().endsWith("$$")) return false;
    if (silent) return true;
    const token = state.push("obsidian_math_block", "", 0);
    token.map = [start, last + 1];
    token.content = value.trimEnd().slice(0, -2).replace(/^\n|\n$/g, "");
    state.line = last + 1;
    return true;
  }, { alt: ["paragraph", "blockquote", "list"] });

  if (parser === fileMarkdown) parser.block.ruler.before("html_block", "markdown_details", (state, start, end, silent) => {
    const line = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
    const open = /^<details( open)?>[ \t]*$/.exec(line(start));
    const summary = start + 1 < end && /^<summary>(.*?)<\/summary>[ \t]*$/.exec(line(start + 1));
    if (!open || !summary || line(start + 2).trim()) return false;
    let depth = 1;
    let fence = "";
    for (let last = start + 3; last < end; last++) {
      const current = line(last);
      const ticks = /^(`{3,}|~{3,})/.exec(current)?.[1];
      if (ticks && !fence) { fence = ticks; continue; }
      if (fence) {
        if (ticks && ticks[0] === fence[0] && ticks.length >= fence.length && current.trim() === ticks) fence = "";
        continue;
      }
      if (/^<details(?: open)?>[ \t]*$/.test(current)) depth++;
      if (/^<\/details>[ \t]*$/.test(current) && --depth === 0) {
        if (silent) return true;
        const token = state.push("markdown_details", "details", 0);
        token.map = [start, last + 1];
        token.meta = { open: !!open[1], summary: summary[1], source: state.getLines(start, last + 1, state.blkIndent, false).trimEnd() };
        token.content = Array.from({ length: last - start - 3 }, (_, i) => {
          const n = start + 3 + i;
          return state.src.slice(state.bMarks[n] + state.blkIndent, state.eMarks[n]);
        }).join("\n");
        state.line = last + 1;
        return true;
      }
    }
    return false;
  }, { alt: ["paragraph", "blockquote", "list"] });

  parser.inline.ruler.before("escape", "obsidian", (state, silent) => {
    const remaining = state.src.slice(state.pos, state.posMax);
    const emit = (type: string, value: string, length: number) => {
      if (!silent) state.push(type, "", 0).content = value;
      state.pos += length;
      return true;
    };
    if (remaining.startsWith("$$")) {
      const end = remaining.indexOf("$$", 2);
      if (end !== -1) return emit("obsidian_math_display", remaining.slice(2, end).replace(/^\n|\n$/g, ""), end + 2);
      return false;
    }
    if (remaining.startsWith("$ ")) return false;
    if (remaining[0] === "$" && !/\s/.test(remaining[1] ?? " ")) {
      let end = 1;
      while ((end = remaining.indexOf("$", end)) !== -1) {
        if (remaining[end - 1] === "\\") { end++; continue; }
        const value = remaining.slice(1, end);
        if (!value.includes("\n") && !/\s$/.test(value) && !/^\d/.test(remaining[end + 1] ?? "") && !/^[\d,.\s]+$/.test(value)) {
          return emit("obsidian_math_inline", value, end + 1);
        }
        break;
      }
    }
    const wiki = /^(!?)\[\[([^\]\n]+)\]\]/.exec(remaining);
    if (wiki) {
      const [target, alias] = wiki[2].split("|");
      const name = target.split("#")[0] || target.slice(1);
      const image = /\.(?:png|jpe?g|gif|webp|svg|avif|heic|bmp|tiff?)$/i.test(target);
      if (wiki[1] && image && !state.env?.file) {
        if (!silent) { const token = state.push("obsidian_image", "", 0); token.content = target; token.meta = { width: /^\d+$/.test(alias ?? "") ? Number(alias) : undefined }; }
        state.pos += wiki[0].length;
        return true;
      }
      if (state.env?.file) return emit("markdown_literal", wiki[0], wiki[0].length);
      if (!wiki[1] && state.env?.keepWikiLinks) {
        if (!silent) {
          const [path, fragment] = target.split("#");
          const href = /\.md$/i.test(path) ? path : `${path}.md`;
          state.push("link_open", "a", 1).attrSet("href", `${href}${fragment ? `#${fragment}` : ""}`);
          state.push("text", "", 0).content = alias || name;
          state.push("link_close", "a", -1);
        }
        state.pos += wiki[0].length;
        return true;
      }
      return emit(wiki[1] ? "obsidian_placeholder" : "text", wiki[1] ? `[${image ? "image" : "embed"}: ${image ? target.split(/[\\/]/).pop() : target}]` : alias || name, wiki[0].length);
    }
    if (state.env?.file && remaining.startsWith("%%")) {
      const close = remaining.indexOf("%%", 2);
      if (close >= 0) return emit("markdown_literal", remaining.slice(0, close + 2), close + 2);
    }
    const highlight = /^==(?=\S)((?:(`+)[\s\S]*?\2(?!`)|\$[^$\n]+\$|(?!=)[\s\S]|=(?!=))+?)==/.exec(remaining);
    if (highlight) {
      if (!silent) {
        const token = state.push("obsidian_highlight", "", 0);
        token.children = parser.parseInline(highlight[1], state.env)[0].children;
      }
      state.pos += highlight[0].length;
      return true;
    }
    // A trailing block id is metadata only outside code/math, at a line end.
    const id = /^\^[a-zA-Z0-9-]+(?=\n|$)/.exec(remaining);
    if (id && !state.env?.preserveMetadata && state.pos > 0 && state.src[state.pos - 1] === " ") {
      if (!silent) state.pending = state.pending.trimEnd();
      state.pos += id[0].length;
      return true;
    }
    return false;
  });
}

// `::` or `:::` with only space (or math, as a space here) beside it, as cards.ts parses it.
const CARD_SEPARATOR = /(?<!\S):{2,3}(?!\S)/;

export type ImageResolver = (target: string, alt: string, width?: number, syntax?: "markdown" | "wiki") => JSONContent | undefined;

function inlines(tokens: Token[], inherited: Mark[] = [], resolveImage?: ImageResolver, resolveRemoteImages = false, file = false): JSONContent[] {
  const result: JSONContent[] = [];
  const marks = [...inherited];
  for (const token of tokens) {
    const type = ({ strong: "bold", em: "italic", s: "strike", link: "link" } as Record<string, string>)[token.type.replace(/_(open|close)$/, "")];
    if (token.nesting === 1 && type) marks.push({ type, ...(type === "link" ? { attrs: { href: token.attrGet("href"), ...(file && token.attrGet("title") ? { title: token.attrGet("title") } : {}) } } : {}) });
    else if (token.nesting === -1 && type) {
      const index = marks.map(mark => mark.type).lastIndexOf(type);
      if (index >= 0) marks.splice(index, 1);
    }
    else if (file && token.type === "html_inline") {
      const previous = result[result.length - 1];
      const layout = previous?.type === "inlineImage" ? imageLayout(readLayout("image", token.content)) : {};
      if (Object.keys(layout).length) {
        Object.assign(previous.attrs!, layout);
        continue;
      }
      if (/^<br\s*\/?>$/i.test(token.content)) { result.push({ type: "hardBreak" }); continue; }
      const underline = /^<u>$/i.test(token.content);
      const highlight = /^<mark(?: data-color="(yellow|green|blue|pink|purple)")?>$/i.exec(token.content);
      const closing = /^<\/(u|mark)>$/i.exec(token.content);
      const closeTag = underline ? "</u>" : highlight ? "</mark>" : null;
      const index = closing ? marks.map(mark => mark.type).lastIndexOf(closing[1].toLowerCase() === "u" ? "underline" : "highlight") : -1;
      if (closeTag && tokens.slice(tokens.indexOf(token) + 1).some(next => next.type === "html_inline" && next.content.toLowerCase() === closeTag)) {
        marks.push(underline ? { type: "underline" } : { type: "highlight", attrs: { color: highlight?.[1]?.toLowerCase() ?? "yellow" } });
      } else if (index >= 0) marks.splice(index, 1);
      else result.push(rawInline(token.content));
    }
    else if (file && token.type === "markdown_literal") result.push(rawInline(token.content));
    else if (token.type === "text" && token.content) result.push(text(token.content, marks));
    else if (token.type === "code_inline") result.push(text(token.content, [{ type: "code" }]));
    else if (token.type === "softbreak") result.push(text("\n", marks));
    else if (token.type === "hardbreak") result.push({ type: "hardBreak" });
    else if (token.type === "obsidian_math_display") result.push({ type: "mathBlock", content: token.content ? [text(token.content)] : [] });
    else if (token.type === "obsidian_math_inline") {
      // Keep the editor's highlight across the formula.
      const highlight = marks.filter(mark => mark.type === "highlight");
      result.push({ type: "inlineMath", content: [text(token.content)], ...(highlight.length ? { marks: highlight } : {}) });
    }
    else if (token.type === "obsidian_highlight") result.push(...inlines(token.children ?? [], [...marks, { type: "highlight", attrs: { color: "yellow" } }], resolveImage, resolveRemoteImages, file));
    else if (token.type === "obsidian_placeholder") result.push({ type: "pastePlaceholder", content: [text(token.content)] });
    else if (token.type === "obsidian_image") result.push(resolveImage?.(token.content, "", typeof token.meta?.width === "number" ? token.meta.width : undefined, "wiki") ?? { type: "pastePlaceholder", content: [text(`[image: ${token.content.split(/[\\/]/).pop()}]`)] });
    else if (token.type === "image") {
      const src = String(token.attrGet("src") ?? "");
      const remote = /^https?:\/\//i.test(src);
      const resolved = (!remote || resolveRemoteImages) && resolveImage?.(src, token.content, undefined, "markdown");
      if (file) {
        const alt = token.children?.map(child => child.content).join("") ?? token.content;
        result.push({ type: "inlineImage", attrs: { src, alt, title: token.attrGet("title") }, ...(marks.length ? { marks: [...marks] } : {}) });
      }
      else if (resolved) result.push(resolved);
      else if (remote) result.push(text(token.content || src, [...marks, { type: "link", attrs: { href: src } }]));
      else result.push({ type: "pastePlaceholder", content: [text(`[image: ${src.split(/[\\/]/).pop()}]`)] });
    }
  }
  return result;
}

/** Schema-independent TipTap JSON; never fetches files or generates identities. */
export type MarkdownImportOptions = { file?: boolean; references?: References; onSourceBlock?: (node: JSONContent, source: string) => void; preserveMetadata?: boolean; removeNoteLinks?: boolean; removeUnsupportedEmbeds?: boolean; keepFrontMatter?: boolean; resolveRemoteImages?: boolean };
export function markdownToJSON(source: string, resolveImage?: ImageResolver, options: MarkdownImportOptions = {}): JSONContent {
  // Retain YAML as literal data, rather than interpreting its delimiters as headings.
  const file = options.file ?? false;
  const parser = file ? fileMarkdown : md;
  const front = file ? /^\uFEFF?---\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source) : options.keepFrontMatter && /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source);
  if (front) source = source.slice(front[0].length);
  // Card boundary lines must survive CommonMark soft-break joining and lazy
  // list continuation. Fenced/indented code remains literal source.
  if (!file) {
    const literalLines = new Set<number>();
    for (const token of md.parse(source, {})) {
      if (["fence", "code_block", "math_block"].includes(token.type) && token.map) {
        for (let line = token.map[0]; line < token.map[1]; line++) literalLines.add(line);
      }
    }
    source = source.split("\n").map((line, index) => !literalLines.has(index) && /^(?:\S.*\s::(?:list|block)|::end)\r?$/.test(line) ? `\n${line}\n` : line).join("\n");
  }
  // Clipboard prose can look like Obsidian metadata (e.g. "x ^2").
  // Only importers know that the source really follows those conventions.
  const env: { references?: References; [key: string]: unknown } = { file, ...(options.references ? { references: { ...options.references } } : {}), keepWikiLinks: options.removeNoteLinks === false, preserveMetadata: file || options.preserveMetadata };
  const tokens = parser.parse(env.preserveMetadata ? source : stripMetadata(source), env);
  function clean(tokens: Token[]): Token[] {
    return tokens.filter(token => !(options.removeUnsupportedEmbeds && (
      (token.type === "obsidian_placeholder" && token.content.startsWith("[embed:")) ||
      (token.type === "image" && /\.(?:pdf|mp4|mp3|wav|mov|docx?|pptx?|xlsx?|zip)(?:[?#].*)?$/i.test(String(token.attrGet("src") ?? "")))
    ))).map(token => {
      if (token.children) {
        if (options.removeNoteLinks && token.type === "inline" && !token.children.some(child => child.type === "code_inline" && child.content.includes("\n"))) {
          const kept = token.content.split("\n").filter(line => !/^\s*(?:\[\[[^\]\n]+\]\]|\[[^\]\n]*\]\((?![a-z]+:)[^)]*\.md(?:#[^)]*)?\))\s*$/i.test(line)).join("\n");
          if (kept !== token.content) {
            token.content = kept;
            token.children = md.parseInline(kept, {})[0].children ?? [];
          }
        }
        {
          // Closing link tokens carry no href. Remove matched pairs together.
          let noteLink = false;
          token.children = token.children.filter(child => {
            if (child.type === "link_open") noteLink = !!options.removeNoteLinks && /^(?![a-z]+:|\/\/)[^?#]*\.md(?:[?#].*)?$/i.test(String(child.attrGet("href") ?? ""));
            if (child.type === "link_close") { const drop = noteLink; noteLink = false; return !drop; }
            return !(child.type === "link_open" && noteLink);
          });
          token.children = clean(token.children);
        }
      }
      return token;
    });
  }
  clean(tokens);
  const root: JSONContent = { type: "doc", content: [] };
  if (front && file) root.content!.push(rawBlock(front[0].replace(/\r?\n$/, "")));
  else if (front) root.content!.push({ type: "codeBlock", attrs: { language: "yaml" }, content: front[1] ? [text(front[1])] : [] });
  const stack = [root];
  const lines = file ? source.replace(/\r\n?/g, "\n").split("\n") : [];
  const sourceBlocks = new Map<JSONContent, string>();
  let endLine = 0;
  const between = (from: number, to: number) => lines.slice(from, to).join("\n").replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");
  const add = (node: JSONContent, map?: Token["map"]) => {
    if (file && stack.length === 1 && map) {
      const gap = between(endLine, map[0]);
      if (gap.trim()) root.content!.push(rawBlock(gap));
      sourceBlocks.set(node, lines.slice(map[0], map[1]).join("\n").replace(/\n+$/, ""));
      endLine = map[1];
    }
    stack[stack.length - 1].content!.push(node);
  };
  for (const token of tokens) {
    if (token.type === "inline") {
      // Callout markers only count at the start of a quoted paragraph.
      let value = token.content;
      const parent = stack[stack.length - 1];
      const callout = !file && stack.some(node => node.type === "blockquote") && /^\[!([\w-]+)\][+-]?(?:[ \t]+([^\n]*))?(?:\n|$)/.exec(value);
      if (callout) {
        const title = callout[2] || callout[1];
        parent.content!.push(...inlines(md.parseInline(title, env)[0].children ?? [], [{ type: "bold" }], resolveImage, options.resolveRemoteImages));
        value = value.slice(callout[0].length);
        if (value) parent.content!.push(text("\n"));
      }
      const item = stack[stack.length - 2];
      if (file && item?.type === "listItem" && item.content?.[0] === parent && stack[stack.length - 3]?.type === "bulletList") {
        value = value.replace(/^\[([ xX])\](?:[ \t]+|$)/, (_, done) => {
          item.attrs = { checked: done !== " " };
          return "";
        });
      } else if (!file && stack.some(node => node.type === "listItem")) value = value.replace(/^\[([ xX])\](?:[ \t]+|$)/, (_, done) => done === " " ? "☐ " : "☑ ");
      parent.content!.push(...inlines(value === token.content ? token.children ?? [] : parser.parseInline(value, env)[0].children ?? [], [], resolveImage, options.resolveRemoteImages, file));
    } else if (token.type === "fence" || token.type === "code_block") {
      const code = token.content.replace(/\n$/, "");
      add({ type: "codeBlock", attrs: { language: token.info.trim().split(/\s/)[0] || null }, content: code ? [text(code)] : [] }, token.map);
    } else if (token.type === "obsidian_math_block") add({ type: "mathBlock", content: token.content ? [text(token.content)] : [] }, token.map);
    else if (file && token.type === "markdown_details") {
      const content = markdownToJSON(token.content, undefined, { file, references: env.references }).content!;
      const summary = inlines(parser.parseInline(String(token.meta?.summary ?? ""), env)[0].children ?? [], [], undefined, true, true);
      // A summary holds only inline content. Anything else stays as source.
      if (summary.some(node => node.type === "mathBlock")) add(rawBlock(String(token.meta?.source ?? "")), token.map);
      else add({ type: "details", attrs: { open: token.meta?.open === true }, content: [
        { type: "detailsSummary", content: summary },
        { type: "detailsContent", content },
      ] }, token.map);
    }
    else if (token.type === "markdown_reference") add(rawBlock(token.content), token.map);
    else if (file && token.type === "html_block") {
      const siblings = stack[stack.length - 1].content!;
      const previous = siblings[siblings.length - 1];
      const layout = readLayout("table", token.content);
      const before = sourceBlocks.get(previous);
      const adjacent = stack.length !== 1 || (token.map && !between(endLine, token.map[0]).trim());
      if (layout && adjacent && previous?.type === "table" && restoreTableLayout(previous, layout)) {
        if (stack.length === 1 && token.map && before !== undefined) {
          sourceBlocks.set(previous, before + "\n\n" + token.content.trimEnd());
          endLine = token.map[1];
        }
      } else add(rawBlock(token.content.replace(/\n$/, "")), token.map);
    }
    else if (token.type === "hr") add({ type: "horizontalRule" }, token.map);
    else if (token.nesting === 1) {
      const type = ({ paragraph: "paragraph", heading: "heading", bullet_list: "bulletList", ordered_list: "orderedList", list_item: "listItem", blockquote: "blockquote", table: "table", tr: "tableRow", th: "tableHeader", td: "tableCell" } as Record<string, string>)[token.type.replace(/_open$/, "")];
      if (!type) continue; // thead/tbody are structural wrappers only
      const node: JSONContent = { type, content: [], ...(type === "heading" ? { attrs: { level: Number(token.tag.slice(1)) } } : type === "orderedList" ? { attrs: { start: Number(token.attrGet("start") || 1) } } : {}) };
      if (file && (type === "tableCell" || type === "tableHeader")) {
        const alignment = /^text-align:(left|center|right)$/.exec(String(token.attrGet("style") ?? ""))?.[1];
        if (alignment) node.attrs = { markdownAlign: alignment };
      }
      add(node, token.map);
      stack.push(node);
      // Table inline tokens have no paragraph wrapper.
      if (type === "tableHeader" || type === "tableCell") { const p = paragraph(); node.content!.push(p); stack.push(p); }
    } else if (token.nesting === -1 && !["thead_close", "tbody_close"].includes(token.type)) {
      if (token.type === "th_close" || token.type === "td_close") stack.pop();
      stack.pop();
    }
  }
  // Obsidian cards are one per line (`Front ::: Back`), but a note card is one
  // per paragraph. Give each line its own paragraph when any line is a card.
  function cardLines(node: JSONContent): JSONContent[] {
    const lines: JSONContent[][] = [[]];
    for (const child of node.content ?? []) {
      if ((child.type === "text" && child.text === "\n") || child.type === "hardBreak") lines.push([]);
      else lines[lines.length - 1].push(child);
    }
    const prose = (line: JSONContent[]) => line.map(child => child.type === "text" && !child.marks?.some(mark => mark.type === "code") ? child.text : " ").join("");
    if (lines.length < 2 || lines.some(line => prose(line).includes("{{")) || !lines.some(line => CARD_SEPARATOR.test(prose(line)))) return [node];
    return lines.filter(line => line.length).map(content => ({ ...node, content }));
  }
  // Image placeholders always occupy their own paragraph, including in lists.
  function split(node: JSONContent): JSONContent[] {
    if (node.type === "paragraph" || node.type === "heading") {
      const result: JSONContent[] = [];
      let run: JSONContent[] = [];
      for (const child of node.content ?? []) {
        if (child.type === "pastePlaceholder" || child.type === "mathBlock" || child.type === "image") {
          if (run.length) result.push({ ...node, content: run });
          result.push(child.type !== "pastePlaceholder" ? child : paragraph(child.content)); run = [];
        } else run.push(child);
      }
      if (run.length || !result.length) result.push({ ...node, content: run });
      if (file && node.type === "paragraph" && result.length === 1 && run.length === 1 && run[0].type === "inlineImage" && !run[0].marks?.length) {
        return [{ ...run[0], type: "image" }];
      }
      return !file && node.type === "paragraph" ? result.flatMap(cardLines) : result;
    }
    const isCell = node.type === "tableCell" || node.type === "tableHeader";
    if (file && isCell && node.content?.[0]?.type === "paragraph") {
      const inline = node.content[0].content ?? [];
      const groups: JSONContent[][] = [[]];
      for (let i = 0; i < inline.length; i++) {
        if (inline[i].type === "hardBreak" && inline[i + 1]?.type === "hardBreak") {
          groups.push([]);
          i++;
        } else groups[groups.length - 1].push(inline[i]);
      }
      node.content = groups.map(paragraph);
    }
    let content = node.content?.flatMap(split);
    // Note cells allow paragraphs and images. Keep display formulas as inline
    // math in a paragraph so both paste and folder import fit the same schema.
    if (node.type === "tableCell" || node.type === "tableHeader") {
      content = content?.map(child => child.type === "mathBlock"
        ? paragraph([{ type: "inlineMath", content: child.content }]) : child);
    }
    // ProseMirror list items require a paragraph first, even when an Obsidian
    // item starts with an image or display formula.
    if (node.type === "listItem" && content?.[0]?.type !== "paragraph") content?.unshift(paragraph());
    if (file && node.type === "blockquote" && !content?.length) content = [paragraph()];
    return [{ ...node, ...(content ? { content } : {}) }];
  }
  if (file) {
    const gap = between(endLine, lines.length);
    if (gap.trim()) root.content!.push(rawBlock(gap));
    root.content = root.content!.flatMap(node => {
      const parsed = split(node);
      const source = sourceBlocks.get(node);
      if (parsed.length === 1 && source !== undefined) options.onSourceBlock?.(parsed[0], source);
      return parsed;
    });
    if (!root.content.length) root.content.push(paragraph());
    return root;
  }
  if (!root.content!.length) root.content!.push(paragraph());
  return split(root)[0];
}

/** Require explicit structure or paired markup; plain prose remains native paste. */
export function looksLikeMarkdown(source: string, file = false): boolean {
  if (/^(?: {0,3}#{1,6}\s+\S| {0,3}[-+*]\s+\S| {0,3}\d+[.)]\s+\S| {0,3}>\s+\S| {0,3}(?:`{3,}|~{3,})|\s*(?:---+|\*\s*\*\s*\*|-\s*-\s*-)\s*$)/m.test(source)) return true;
  const doc = markdownToJSON(source, undefined, { file });
  function rich(node: JSONContent): boolean {
    return Boolean(node.marks?.length || !["doc", "paragraph", "text"].includes(node.type ?? "") || node.content?.some(rich));
  }
  // Wiki links and removed metadata intentionally become ordinary text.
  return rich(doc) || /!?\[\[[^\]\n]+\]\]|%%[\s\S]*?%%| \^[\w-]+\s*$/.test(source);
}
