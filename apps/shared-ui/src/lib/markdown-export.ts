import type { JSONContent } from "@tiptap/core";
import { AUDIO_FALLBACK, audioLabel, mediaAlt, recordingId } from "./card-audio.ts";
import { exportTable, imageLayout, layoutComment } from "./markdown-layout";
import type { DocumentRecord } from "./documents";

export const documentBoundary = "<!-- memnoter:documents -->";

export function backupDocument(doc: Pick<DocumentRecord, "id" | "kind" | "name" | "contentId">) {
  // The path stays stable as revisions change. LaTeX projects are ZIP archives.
  const extension = doc.kind === "latex" ? "zip" : doc.kind === "handwriting" ? "memink" : doc.kind === "markdown" ? "md" : doc.kind === "recording" ? "m4a" : doc.kind;
  const filename = `${doc.id}.${extension}`;
  return { name: doc.name, filename, asset_id: doc.contentId };
}

export function markdownLabel(text: string) {
  return text.replace(/[\\\[\]]/g, "\\$&").replace(/[\r\n]+/g, " ");
}

function escapeText(text: string) {
  // Leave Memnoter's ::, :::, ::list, ::block, ::end and {{cloze}} syntax intact.
  return text.replace(/[\\`*_\[\]<>~$!]/g, "\\$&")
    .replace(/^([ \t]*)([#>+-]|\d+[.)])(?=\s)/gm, (_, indent, marker: string) =>
      indent + marker.replace(/[.)#>+-]$/, "\\$&"))
    .replace(/^([ \t]*)([-=])(?=[-=]*[ \t]*$)/gm, "$1\\$2");
}

function destination(href: string) {
  return href.replace(/[\s()<>\\]/g, char => encodeURIComponent(char).replace(/\(/g, "%28").replace(/\)/g, "%29"));
}

function codeFence(text: string, minimum: number) {
  const longest = (text.match(/`+/g) ?? [])
    .reduce((max, run) => Math.max(max, run.length), 0);
  return "`".repeat(Math.max(minimum, longest + 1));
}

type MarkdownExportOptions = {
  file?: boolean;
  sourceForBlock?: (node: JSONContent, markdown: string) => string | undefined;
  separatorForBlocks?: (previous: JSONContent, next: JSONContent) => string | undefined;
};

export function jsonToMarkdown(doc: JSONContent, imagePath: (id: string) => string, options: MarkdownExportOptions = {}) {
  const { file, sourceForBlock, separatorForBlocks } = options;
  const children = (node: JSONContent) => node.content ?? [];
  const plain = (node: JSONContent): string => node.text ?? children(node).map(plain).join("");
  const inline = (node: JSONContent) => file ? marked(children(node)) : children(node).map(render).join("");
  const title = (value: unknown) => typeof value === "string" && value ? ` "${value.replace(/[\\"]/g, "\\$&").replace(/\r?\n/g, " ")}"` : "";
  const target = (value: string) => !value ? "" : !file ? destination(value) : /^[^\s()<>\\]+$/.test(value) ? value : `<${value.replace(/[<>\\]/g, "\\$&")}>`;

  // Coalesce adjacent runs under a mark, keeping nested formatting and links
  // together when a user bolds only part of an already-formatted phrase.
  function marked(nodes: JSONContent[], depth = 0): string {
    let output = "";
    for (let i = 0; i < nodes.length;) {
      const mark = nodes[i].marks?.[depth];
      if (!mark) {
        output += render(nodes[i++]);
        continue;
      }
      const key = JSON.stringify(mark);
      let end = i + 1;
      while (end < nodes.length && JSON.stringify(nodes[end].marks?.[depth]) === key) end++;
      const run = nodes.slice(i, end);
      const raw = run.map(plain).join("");
      const body = mark.type === "code" ? raw : marked(run, depth + 1);
      if (mark.type === "code") {
        const ticks = codeFence(raw, 1);
        const pad = /^`|`$/.test(raw) || (/^ .* $/.test(raw) && raw.trim()) ? " " : "";
        output += ticks + pad + raw + pad + ticks;
      } else if (mark.type === "link" && typeof mark.attrs?.href === "string") {
        output += `[${body}](${target(mark.attrs.href)}${title(mark.attrs.title)})`;
      } else {
        const markers: Record<string, [string, string]> = { bold: ["**", "**"], italic: ["*", "*"], strike: ["~~", "~~"], underline: ["<u>", "</u>"] };
        const color = ["green", "blue", "pink", "purple"].includes(mark.attrs?.color) ? mark.attrs?.color : "yellow";
        const delimiters = mark.type === "highlight" ? [`<mark data-color="${color}">`, "</mark>"] : markers[mark.type];
        output += delimiters ? body.replace(/\S(?:[\s\S]*\S)?/, value => delimiters[0] + value + delimiters[1]) : body;
      }
      i = end;
    }
    return output;
  }
  const blocks = (node: JSONContent) => {
    let result = "";
    let previous: JSONContent | undefined;
    for (const child of children(node)) {
      const rendered = render(child);
      const markdown = node === doc ? sourceForBlock?.(child, rendered) ?? rendered : rendered;
      if (!markdown) continue;
      if (previous) result += (node === doc ? separatorForBlocks?.(previous, child) : undefined) ?? "\n\n";
      result += markdown;
      previous = child;
    }
    return result;
  };

  function render(node: JSONContent): string {
    switch (node.type) {
      case "text": {
        const raw = file ? node.text ?? "" : (node.text ?? "").split(AUDIO_FALLBACK).join("");
        let value = escapeText(raw);
        if (file) return value.replace(/&/g, "&amp;").replace(/==/g, "\\=\\=");
        for (const mark of node.marks ?? []) {
          if (mark.type === "code") {
            const ticks = codeFence(raw, 1);
            const pad = /^`|`$/.test(raw) || (/^ .* $/.test(raw) && raw.trim()) ? " " : "";
            value = ticks + pad + raw + pad + ticks;
          } else if (raw.trim()) {
            const markers: Record<string, string> = { bold: "**", italic: "*", strike: "~~", highlight: "==" };
            const marker = markers[mark.type];
            if (marker) value = value.replace(/\S(?:[\s\S]*\S)?/, body => marker + body + marker);
            if (mark.type === "link" && typeof mark.attrs?.href === "string") {
              value = `[${value}](${destination(mark.attrs.href)})`;
            }
          }
        }
        return value;
      }
      case "heading":
        return "#".repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))) + " " + inline(node).replace(/#+(?=[ \t]*$)/, hashes => hashes.replace(/#/g, "\\#"));
      case "markdownSource":
        return plain(node);
      case "markdownLiteral":
        return node.attrs?.source ?? "";
      case "details":
        if (file) return `<details${node.attrs?.open ? " open" : ""}>\n<summary>${inline(children(node)[0]).replace(/\n/g, " ")}</summary>\n\n${blocks(children(node)[1])}\n\n</details>`;
        return blocks(node);
      case "paragraph":
      case "detailsSummary":
        return inline(node);
      case "mention":
        return "@reference";
      case "hardBreak":
        return "  \n";
      case "inlineMath":
        return `$${plain(node)}$`;
      case "mathBlock":
        return `${node.attrs?.cloze ? "**Cloze answer**\n\n" : ""}$$\n${plain(node)}\n$$`;
      case "horizontalRule":
        return "---";
      case "codeBlock":
      case "mermaidView": {
        const source = plain(node);
        const ticks = codeFence(source, 3);
        const language = node.type === "mermaidView" ? "mermaid" : typeof node.attrs?.language === "string"
          ? node.attrs.language.replace(/[^\w+-]/g, "") : "";
        return `${ticks}${language}\n${source}\n${ticks}`;
      }
      case "image":
      case "inlineImage": {
        const id: unknown = node.attrs?.fileId;
        const src: unknown = node.attrs?.src;
        const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
        const asset = typeof id === "string" && id ? id : file ? null : recordingId(src);
        const path = asset ? imagePath(asset) : typeof src === "string" ? src : "";
        if (file) {
          const presentation = imageLayout(node.attrs);
          const image = `![${markdownLabel(alt)}](${target(path)}${title(node.attrs?.title)})`;
          return Object.keys(presentation).length ? image + layoutComment("image", presentation) : image;
        }
        const audio = audioLabel(alt);
        const label = markdownLabel(audio?.name ?? mediaAlt(alt));
        return path ? `${audio ? "" : "!"}[${label}](${destination(path)})` : label;
      }
      case "orderedList":
      case "bulletList":
      case "taskList": {
        const start = Number(node.attrs?.start) || 1;
        return children(node).map((item, index) => {
          const prefix = node.type === "orderedList" ? `${start + index}. ` : "- ";
          const check = (item.type === "taskItem" || (file && node.type === "bulletList" && typeof item.attrs?.checked === "boolean")) ? (item.attrs?.checked ? "[x] " : "[ ] ") : "";
          const [first = "", ...rest] = (check + blocks(item)).split("\n");
          return [prefix + first, ...rest.map(line => line ? " ".repeat(prefix.length) + line : "")].join("\n");
        }).join("\n");
      }
      case "blockquote":
      case "pdfTextQuote":
        return blocks(node).split("\n").map(line => line ? "> " + line : ">").join("\n");
      case "table": {
        if (file) return exportTable(node, cell =>
          children(cell).map(child => render(child).replace(/ *\n/g, "<br>")).join("<br><br>").replace(/\|/g, "\\|"));
        const rows = children(node).map(row => children(row).map(cell =>
          blocks(cell).replace(/\|/g, "\\|").replace(/\n+/g, "<br>")));
        const [first, ...rest] = rows;
        if (!first?.length) return "";
        const row = (cells: string[]) => "| " + cells.join(" | ") + " |";
        return [row(first), row(first.map(() => "---")), ...rest.map(row)].join("\n");
      }
      default:
        return node.text ?? blocks(node);
    }
  }

  return blocks(doc);
}
