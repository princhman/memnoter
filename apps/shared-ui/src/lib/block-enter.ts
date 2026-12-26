import { Extension } from "@tiptap/core";
import { canSplit } from "@tiptap/pm/transform";
import { keydownHandler } from "@tiptap/pm/keymap";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { getFoldedRanges } from "./heading-fold";
import { codeIndentUnit } from "./editor-schema/code-indent";
import { cardGroupsOf } from "./cards";

export const codeFence = /^```(?:[ \t]*([a-zA-Z][\w+.-]*))?[ \n]$/;

const blocks = new Set(["codeBlock", "mathBlock", "blockquote", "details", "bulletList", "orderedList"]);

export const BlockEnter = Extension.create({
  name: "blockEnter",
  // Own these keys before node keymaps, including Details' title handling.
  priority: 1100,
  addProseMirrorPlugins() {
    const blockDepth = () => {
      const { $head } = this.editor.state.selection;
      for (let depth = $head.depth; depth > 0; depth--) {
        if (blocks.has($head.node(depth).type.name)) return depth;
      }
      return 0;
    };

    const leave = (depth: number, trimEmptyLine = false, trailingIndent = 0) => {
      const { state, view } = this.editor;
      const { $head } = state.selection;
      const tr = state.tr;
      const after = $head.after(depth);
      if (trimEmptyLine) {
        if ($head.parent.type.spec.code || $head.parent.lastChild?.type.name === "hardBreak") {
          if ($head.parent.content.size) tr.delete($head.pos - 1 - trailingIndent, $head.pos);
          else tr.delete($head.before(depth), after);
        } else {
          // Remove the empty paragraph, or its now-empty list item/wrapper.
          let removeDepth = $head.depth;
          while (removeDepth > depth && $head.node(removeDepth - 1).childCount === 1) removeDepth--;
          const node = $head.node(removeDepth);
          const parent = $head.node(removeDepth - 1);
          const index = $head.index(removeDepth - 1);
          if (parent.canReplace(index, index + 1)) {
            tr.delete($head.before(removeDepth), $head.after(removeDepth));
          } else if (node.type.name !== "detailsContent") {
            return false;
          }
          // Details requires a body paragraph even when its last line is empty.
        }
      }
      let pos = tr.mapping.map(after);
      // A list card takes one list and nothing else, so leaving it goes past `::end`.
      const card = depth === 1 && cardGroupsOf(tr.doc).find(group => group.kind === "list" && group.closer === pos);
      if (card) {
        pos = card.to;
        const next = tr.doc.nodeAt(pos);
        if (next?.type.name === "paragraph" && !next.content.size) {
          view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView());
          return true;
        }
      }
      const paragraph = state.schema.nodes.paragraph;
      const $pos = tr.doc.resolve(pos);
      if (!$pos.parent.canReplaceWith($pos.index(), $pos.index(), paragraph)) return false;
      tr.insert(pos, paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, pos + 1));
      view.dispatch(tr.scrollIntoView());
      return true;
    };

    // Resolve the last direct child, never a textblock inside a final table,
    // list or details block. Reusing an empty paragraph preserves its marks.
    const continueAtEnd = (end: number) => {
      const { state, view } = this.editor;
      const tr = state.tr;
      const last = tr.doc.resolve(end).nodeBefore;
      const reuse = last?.type.name === "paragraph" && last.content.size === 0;
      const pos = reuse ? end - last.nodeSize + 1 : end + 1;
      if (!reuse) tr.insert(end, state.schema.nodes.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, pos));
      // HeadingFold and foldableBlockReveal open every ancestor hiding this
      // selection in the same history event, including folded subsections.
      view.dispatch(tr.scrollIntoView());
      return true;
    };

    const handleKeyDown = keydownHandler({
      "Mod-Enter": () => {
        const { $head, empty } = this.editor.state.selection;
        if (empty && $head.depth === 1 && $head.parent.type.name === "heading" &&
            typeof this.editor.commands.insertSection === "function") {
          return this.editor.commands.insertSection("sibling");
        }
        const depth = blockDepth() || ($head.parent.type.name === "heading" ? $head.depth : 0);
        return depth ? leave(depth) : false;
      },
      "Shift-Enter": () => {
        if (!blockDepth()) return false;
        if (this.editor.state.selection.$head.parent.type.spec.code) {
          const { state, view } = this.editor;
          view.dispatch(state.tr.insertText("\n").scrollIntoView());
          return true;
        }
        const { state, view } = this.editor;
        view.dispatch(state.tr.replaceSelectionWith(state.schema.nodes.hardBreak.create(), true).scrollIntoView());
        return true;
      },
      Enter: () => {
        const { selection } = this.editor.state;
        const { $head } = selection;
        const parent = $head.parent;
        if (selection.empty && $head.depth === 1 && parent.type.name === "heading" &&
            $head.parentOffset === parent.content.size) {
          const folded = getFoldedRanges(this.editor.state).find(range => range.heading === $head.before());
          if (folded) return continueAtEnd(folded.to);
        }
        const depth = blockDepth();
        if (!depth) return false;
        // Inline formulas own Enter to finish editing their source.
        if (parent.type.name === "inlineMath") return false;
        const atEnd = $head.parentOffset === parent.content.size;
        const indentCode = parent.type.name === "codeBlock" && parent.attrs.language !== "mermaid";
        const source = parent.type.spec.code ? parent.textContent : "";
        const trailingIndent = indentCode ? source.match(/\n([ \t]*)$/)?.[1] : undefined;
        const emptyLine = parent.content.size === 0 ||
          trailingIndent !== undefined ||
          (parent.type.spec.code && source.endsWith("\n")) ||
          parent.lastChild?.type.name === "hardBreak";
        let last = true;
        for (let d = $head.depth; d > depth; d--) {
          if ($head.index(d - 1) !== $head.node(d - 1).childCount - 1) last = false;
        }
        if (selection.empty && atEnd && emptyLine && last) return leave(depth, true, trailingIndent?.length);
        if (indentCode && selection.$from.sameParent(selection.$to)) {
          const offset = selection.$from.parentOffset;
          const before = source.slice(0, offset);
          const line = before.slice(before.lastIndexOf("\n") + 1);
          const indent = line.match(/^[ \t]*/)?.[0] ?? "";
          const end = line.trimEnd();
          // A trailing `::` (Rust, C++ paths) doesn't open a scope.
          const opensScope = /(?:[{\[(]|(?<!:):)$/.test(end);
          const extra = opensScope ? codeIndentUnit(source) : "";
          const { state, view } = this.editor;
          view.dispatch(state.tr.insertText("\n" + indent + extra).scrollIntoView());
          return true;
        }
        if (parent.type.spec.code) return this.editor.commands.newlineInCode();
        if (parent.type.name === "detailsSummary") {
          if (selection.empty && !$head.node(depth).attrs.open) {
            return continueAtEnd($head.after(depth) - 2);
          }
          // An open title continues at the start of the body, as before.
          const pos = $head.after() + 1;
          const tr = this.editor.state.tr;
          const content = tr.doc.nodeAt(pos - 1);
          if (!content) return false;
          if (content.firstChild?.type.name !== "paragraph" || content.firstChild.content.size) {
            tr.insert(pos, this.editor.schema.nodes.paragraph.create());
          }
          tr.setNodeMarkup($head.before(depth), undefined, { ...$head.node(depth).attrs, open: true });
          tr.setSelection(TextSelection.create(tr.doc, pos + 1));
          this.editor.view.dispatch(tr.scrollIntoView());
          return true;
        }
        // Upstream refuses to split an empty item and falls back to a
        // paragraph inside that item. A non-final empty item still needs a sibling.
        if (parent.content.size === 0 && $head.node(-1).type.name === "listItem" &&
          canSplit(this.editor.state.doc, $head.pos, 2)) {
          this.editor.view.dispatch(this.editor.state.tr.split($head.pos, 2).scrollIntoView());
          return true;
        }
        return this.editor.commands.first(({ commands }) => [
          () => commands.splitListItem("listItem"),
          () => commands.splitBlock(),
        ]);
      },
    });
    return [new Plugin({
      props: {
        handleKeyDown: (view, event) => {
          if (event.isComposing || view.composing) return false;
          if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey &&
              (blockDepth() || view.state.selection.$head.parent.type.name === "heading")) {
            // Suggestions can use custom keys and run below node keymaps.
            // Give their active popup the real event before splitting a block.
            for (const plugin of view.state.plugins) {
              const suggestion: unknown = plugin.getState(view.state);
              if (suggestion && typeof suggestion === "object" &&
                "active" in suggestion && suggestion.active === true &&
                "decorationId" in suggestion && typeof suggestion.decorationId === "string" &&
                plugin.props.handleKeyDown?.call(plugin, view, event)) return true;
            }
            const { selection, plugins } = view.state;
            const { $head } = selection;
            if (selection.empty && $head.parent.type.name === "paragraph" &&
                $head.parentOffset === $head.parent.content.size &&
                codeFence.test($head.parent.textContent + "\n")) {
              // Nested blocks own Enter before TipTap's input rules.
              if (plugins.some(plugin => plugin.spec.isInputRules &&
                  plugin.props.handleKeyDown?.call(plugin, view, event))) return true;
            }
          }
          return handleKeyDown(view, event);
        },
      },
    })];
  },
});
