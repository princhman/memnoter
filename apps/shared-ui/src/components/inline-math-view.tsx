import { Kbd } from "@/components/ui/kbd";
import { type Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { Decoration, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import "katex/dist/katex.min.css";
import { createViewportRenderer } from "@/lib/viewport-renderer";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { RemoveFormatting, Sigma } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { action, formatKeys } from "@/lib/shortcuts";

import { InlineMath, cleanMathText, renderKatex } from "@/lib/inline-math";
function PreviewAction({ label, hint, onClick, children }: {
  label: string;
  hint: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            // Keep the caret in the formula until the command runs.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>
        <span className="inline-flex items-center gap-2">
          <strong className="font-medium">{label}</strong>
          <Kbd>{hint}</Kbd>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function PreviewActions({ editor }: { editor: Editor }) {
  return (
    <>
      <PreviewAction
        label="Convert to text"
        hint={formatKeys(action("math.inline").keys)}
        onClick={() => editor.chain().focus().toggleInlineMath().run()}
      >
        <RemoveFormatting />
      </PreviewAction>
      <PreviewAction
        label="Math block"
        hint={formatKeys(action("math.block").keys)}
        onClick={() => editor.chain().focus().toggleMathBlock().run()}
      >
        <Sigma />
      </PreviewAction>
    </>
  );
}

export const InlineMathView = InlineMath.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      renderPreviewActions(element, editor) {
        const root = createRoot(element);
        flushSync(() => root.render(<PreviewActions editor={editor} />));
        return () => root.unmount();
      },
    };
  },
  addNodeView() {
    // Dense notes can have hundreds of inline formulas. Typeset the first
    // screen plus a few lines ahead instead of a second screen on open.
    const deferRender = createViewportRenderer(96);
    const isEditing = (decos: readonly Decoration[]) =>
      decos.some((decoration) => decoration.spec.mathEditing);
    const editor = this.editor;
    const template = document.createElement("span");
    template.className = "inline-math inline-math-widget [&>.katex-error]:[overflow-wrap:anywhere]";
    template.dataset.type = "inline-math";
    template.contentEditable = "false";
    template.setAttribute("data-render-pending", "");

    // No per-formula DOM event handlers. ProseMirror delegates the pointer
    // event through the editor root before its normal mousedown handling.
    class ReadFormula implements NodeView {
      dom = template.cloneNode(false) as HTMLSpanElement;
      cancel?: () => void;
      node: PMNode;
      getPos: () => number | undefined;

      constructor(node: PMNode, getPos: () => number | undefined) {
        this.node = node;
        this.getPos = getPos;
        const tex = cleanMathText(node.textContent);
        if (tex.trim()) {
          this.dom.textContent = tex;
          this.cancel = deferRender(this.dom, () => this.render());
        } else {
          this.dom.classList.add("is-empty");
          this.dom.removeAttribute("data-render-pending");
        }
      }

      render() {
        this.cancel?.();
        this.cancel = undefined;
        renderKatex(this.dom, cleanMathText(this.node.textContent));
        this.dom.removeAttribute("data-render-pending");
      }

      destroy() {
        this.cancel?.();
      }

      update(nextNode: PMNode, nextDecorations: readonly Decoration[]) {
        return this.node.eq(nextNode) && !isEditing(nextDecorations);
      }

      ignoreMutation(mutation: ViewMutationRecord) {
        return mutation.type !== "selection" && this.dom.contains(mutation.target);
      }

      stopEvent(event: Event) {
        if (event.type === "mousedown" && event instanceof MouseEvent && event.button === 0) {
          event.preventDefault();
          this.click(event);
        }
        return true;
      }

      click(event: MouseEvent) {
        if (this.cancel) this.render();
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const { dom, node: currentNode } = this;
        const rect = dom.getBoundingClientRect();
        const edge = Math.min(6, rect.width / 4);
        // Rendered math and LaTeX have different widths. Map the click's
        // relative position to a source character boundary before revealing it.
        const fraction = Math.max(0, Math.min(1,
          (event.clientX - rect.left) / (rect.width || 1),
        ));
        const characters = Array.from(currentNode.textContent);
        const offset = characters
          .slice(0, Math.round(fraction * characters.length))
          .join("").length;
        // The outer edges place the caret in surrounding text; the middle edits.
        const target =
          event.clientX <= rect.left + edge
            ? pos
            : event.clientX >= rect.right - edge
              ? pos + currentNode.nodeSize
              : pos + 1 + offset;
        const { view } = editor;
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, target)),
        );
        view.focus();
      }
    }

    return ({ node, decorations, getPos }) => {
      if (!isEditing(decorations)) return new ReadFormula(node, getPos);
      const dom = document.createElement("span");
      dom.className = "inline-math";
      dom.dataset.type = "inline-math";
      // The source remains in ProseMirror. Only a selection entering the
      // formula needs a DOM text node. Switching modes replaces the view
      // because ProseMirror binds contentDOM once, when the view is created.
      const contentDOM = document.createElement("span");
      contentDOM.className = "inline-math-source";
      dom.contentEditable = "true";
      dom.append(contentDOM);
      return {
        dom,
        contentDOM,
        update(nextNode, nextDecorations) {
          return nextNode.type === node.type && isEditing(nextDecorations);
        },
        setSelection(anchor, head) {
          const pos = getPos();
          if (typeof pos !== "number") return;
          const selection = dom.ownerDocument.getSelection();
          if (!selection) return;
          const from = editor.view.domAtPos(pos + 1 + anchor);
          const to = editor.view.domAtPos(pos + 1 + head);
          // WebKit can consider the outer boundary equivalent to offset zero
          // inside the source. Explicitly enter the editable text in both cases.
          selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
        },
      };
    };
  },
});
