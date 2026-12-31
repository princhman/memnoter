import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { audioLabel, mediaAlt, recordingId } from "./card-audio";
import { addLineAfterInsertedBlock } from "./editor-schema/image-plugins";
import { Extension, InputRule, Node } from "@tiptap/core";

export const MarkdownSource = Node.create({
  name: "markdownSource",
  group: "block",
  content: "text*",
  code: true,
  defining: true,
  marks: "",
  parseHTML: () => [{ tag: "pre[data-markdown-source]", preserveWhitespace: "full" }],
  renderHTML: () => ["pre", { class: "whitespace-pre-wrap", "data-markdown-source": "" }, ["code", 0]],
});

export const MarkdownLiteral = Node.create({
  name: "markdownLiteral",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ source: { default: "" } }),
  renderText: ({ node }) => node.attrs.source,
  parseHTML: () => [{ tag: "span[data-markdown-literal]", getAttrs: element => ({ source: element.textContent ?? "" }) }],
  renderHTML: ({ node }) => ["span", { class: "whitespace-pre-wrap", "data-markdown-literal": "" }, node.attrs.source || ""],
});

export function markdownListItem(item: Node) {
  return item.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        checked: {
          default: null,
          parseHTML: el => el.hasAttribute("data-task") ? el.getAttribute("data-task") === "true" : null,
          renderHTML: attrs => typeof attrs.checked === "boolean" ? { "data-task": String(attrs.checked) } : {},
        },
      };
    },
    addInputRules() {
      return [...(this.parent?.() ?? []), new InputRule({
        find: /^\[([ xX])\]\s$/,
        handler: ({ state, chain, range, match }) => {
          if (state.selection.$from.depth < 2 || state.selection.$from.node(-1)?.type.name !== "listItem" ||
              !this.editor.isActive("bulletList")) return;
          chain().deleteRange(range).updateAttributes("listItem", { checked: match[1] !== " " }).run();
        },
      })];
    },
    addNodeView() {
      return ({ node, editor, getPos }) => {
        const dom = document.createElement("li");
        const contentDOM = document.createElement("div");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.contentEditable = "false";
        input.setAttribute("aria-label", "Task complete");
        const update = (current: typeof node) => {
          const { checked } = current.attrs;
          if (typeof checked === "boolean") {
            dom.dataset.task = String(checked);
            input.checked = checked;
            if (!input.parentNode) dom.prepend(input);
          } else {
            delete dom.dataset.task;
            input.remove();
          }
        };
        input.addEventListener("mousedown", event => event.stopPropagation());
        input.addEventListener("change", () => {
          const pos = getPos();
          if (typeof pos !== "number") return;
          const { state, dispatch } = editor.view;
          const current = state.doc.nodeAt(pos);
          if (!current || !editor.isEditable) {
            if (current) update(current);
            return;
          }
          dispatch(state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, checked: input.checked }));
        });
        dom.append(contentDOM);
        update(node);
        return {
          dom, contentDOM,
          update: current => {
            if (current.type !== node.type) return false;
            update(current);
            return true;
          },
          stopEvent: event => event.target === input,
          ignoreMutation: mutation => mutation.type !== "selection" && !contentDOM.contains(mutation.target),
        };
      };
    },
  });
}

// Native image files go through FileHandler. Rich clipboard HTML can also
// contain an image URL or a reference to an asset in a module note.
export const MarkdownClipboardImages = Extension.create({
  name: "markdownClipboardImages",
  priority: 110,
  addGlobalAttributes() {
    return [{
      // Ties a top-level block to its text in the opened file (see openMarkdown).
      types: ["paragraph", "heading", "bulletList", "orderedList", "blockquote", "codeBlock", "table",
        "image", "details", "mathBlock", "horizontalRule", "markdownSource"],
      attributes: { sourceBlock: {
        default: null,
        parseHTML: element => element.getAttribute("data-source-block"),
        renderHTML: attrs => attrs.sourceBlock ? { "data-source-block": attrs.sourceBlock } : {},
      } },
    }, {
      types: ["image", "inlineImage"],
      attributes: { clipboardImage: { default: false, rendered: false } },
    }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handlePaste(view, event, slice) {
          const clipboard = event.clipboardData;
          if (!clipboard || clipboard.files.length || !clipboard.getData("text/html")) return false;
          const map = (fragment: Fragment): Fragment => {
            const nodes: PMNode[] = [];
            let changed = false;
            fragment.forEach(node => {
              const content = map(node.content);
              let next = content === node.content ? node : node.copy(content);
              if (node.type.name === "image" || node.type.name === "inlineImage") {
                const { src, fileId, alt } = node.attrs;
                const audio = audioLabel(alt)?.name ?? (recordingId(src) ? mediaAlt(alt || "Recording") : undefined);
                // A Markdown file can't hold a note's audio or recording. Keep its name.
                if (audio) next = node.isInline ? view.state.schema.text(audio, node.marks)
                  : view.state.schema.nodes.paragraph.create(null, view.state.schema.text(audio));
                else next = node.type.create({
                  ...node.attrs,
                  clipboardImage: !!fileId || !/^data:image\//i.test(src ?? ""),
                  imageId: null, masks: [], pdfSource: null, drawing: null,
                }, null, node.marks);
              }
              changed ||= next !== node;
              nodes.push(next);
            });
            return changed ? Fragment.fromArray(nodes) : fragment;
          };
          const content = map(slice.content);
          if (content === slice.content) return false;
          const pasted = new Slice(content, slice.openStart, slice.openEnd);
          const transaction = view.state.tr.replaceSelection(pasted);
          if (content.content.every(node => node.type.name === "image")) addLineAfterInsertedBlock(transaction);
          view.dispatch(transaction.setMeta("paste", true).setMeta("uiEvent", "paste").scrollIntoView());
          return true;
        },
      },
    })];
  },
});
