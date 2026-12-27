import { Extension, type JSONContent } from "@tiptap/core";
import { Fragment, Slice, type Schema } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { consumePlainClozeCut } from "./cloze-clipboard.ts";
import { looksLikeMarkdown, markdownToJSON } from "./markdown-paste.ts";

// Older schemas retain readable content, including table cells and formulas.
export function compatible(node: JSONContent, schema: Schema): JSONContent[] {
  const content = node.content?.flatMap(child => compatible(child, schema));
  const tableTypes = ["table", "tableRow", "tableHeader", "tableCell"];
  if (!schema.nodes[node.type ?? ""] || (tableTypes.includes(node.type ?? "") && tableTypes.some(type => !schema.nodes[type]))) {
    if (["heading", "codeBlock", "mathBlock"].includes(node.type ?? "")) return [{ type: "paragraph", content }];
    if (node.type === "hardBreak") return [{ type: "text", text: "\n" }];
    if (node.type === "horizontalRule") return [{ type: "paragraph", content: [{ type: "text", text: "---" }] }];
    return content ?? [];
  }
  return [{ ...node, ...(content ? { content } : {}), ...(node.marks ? { marks: node.marks.filter(mark => schema.marks[mark.type]) } : {}) }];
}

export const MarkdownPaste = Extension.create<{ file: boolean }>({
  name: "markdownPaste",
  priority: 1100,
  addOptions: () => ({ file: false }),
  addProseMirrorPlugins() {
    let literal = false;
    const file = this.options?.file ?? false;
    return [new Plugin({
      props: {
        handleDOMEvents: {
          keydown(_view, event) { literal = event.shiftKey && (event.metaKey || event.ctrlKey); return false; },
          keyup() { literal = false; return false; },
          blur() { literal = false; return false; },
          paste(view, event) {
            const data = event.clipboardData;
            const bypass = literal;
            literal = false;
            if (view.editable === false || !data || data.files.length || Array.from(data.items ?? []).some(item => item.kind === "file")) return false;
            // Internal editor HTML carries identities and an exact PM slice.
            const html = data.getData("text/html");
            if (bypass && !file) consumePlainClozeCut(html, data.getData("text/plain"));
            if (!bypass && /data-pm-slice\s*=/i.test(html)) return false;
            // Reading-view plain text can contain Markdown-looking code (e.g.
            // C pointer declarations). Its structured HTML is authoritative;
            // reparsing that flattened text loses headings, lists and code.
            if (!bypass && /<(?:h[1-6]|ul|ol|table)\b/i.test(html)) return false;
            // Menus and find inputs can live under the editor's DOM tree.
            const target = event.target as HTMLElement | null;
            if (target?.closest?.("input, textarea, [contenteditable='false']")) return false;
            const { $from, $to } = view.state.selection;
            for (const $pos of [$from, $to]) {
              for (let depth = $pos.depth; depth > 0; depth--) {
                const node = $pos.node(depth);
                if (node.type.spec.code || ["inlineMath", "mathBlock"].includes(node.type.name)) return false;
              }
            }
            // Markdown source can arrive with a plain HTML/pre wrapper.
            // Structured reading-view HTML above stays on native paste.
            const source = data.getData("text/plain");
            if (!source || (!bypass && !looksLikeMarkdown(source, file))) return false;
            const converted: JSONContent = bypass
              ? { type: "doc", content: source.split(/\r?\n/).map(line => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] })) }
              : markdownToJSON(source, undefined, { preserveMetadata: true, file });
            const json = compatible(converted, view.state.schema)[0];
            const doc = view.state.schema.nodeFromJSON(json);
            doc.check();
            // Open only paragraph edges: plain text can join the current block,
            // while explicit headings, lists and math keep their block identity.
            const openEdge = (node: typeof doc.firstChild) => node?.type.name === "paragraph" && !/^\[(?:image|embed): .+\]$/.test(node.textContent) ? 1 : 0;
            const first = openEdge(doc.firstChild);
            const last = openEdge(doc.lastChild);
            const slice = new Slice(Fragment.from(doc.content), first, last);
            const undoManager = yUndoPluginKey.getState(view.state)?.undoManager;
            undoManager?.stopCapturing();
            const tr = closeHistory(view.state.tr).replaceSelection(slice).scrollIntoView();
            // Don't set uiEvent=paste: TipTap's paste rules would reinterpret
            // literal card/math/code contents that have already been parsed.
            view.dispatch(tr);
            undoManager?.stopCapturing();
            event.preventDefault();
            return true;
          },
        },
      },
    })];
  },
});
