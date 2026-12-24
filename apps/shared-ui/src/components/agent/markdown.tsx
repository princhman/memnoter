import { memo } from "react";
import MarkdownIt from "markdown-it";
import { renderLatex } from "@/lib/latex-render";

// The reply can quote untrusted notes, so no HTML, and nothing that loads or
// leads anywhere: a picture or link address could carry note text away.
const markdown = new MarkdownIt({ html: false, breaks: true }).disable(["image", "link", "autolink", "reference"]);

const MATH_OR_CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

function render(text: string) {
  const math: string[] = [];
  const source = text.replace(MATH_OR_CODE, (match, code, display, inline) =>
    code ? match : `${math.push(renderLatex(display ?? inline, display !== undefined)) - 1}`);
  return markdown.render(source).replace(/(\d+)/g, (_, index) => math[Number(index)]);
}

export const ReplyMarkdown = memo(function ReplyMarkdown({ text }: { text: string }) {
  return <div className="agent-reply select-text"
    dangerouslySetInnerHTML={{ __html: render(text) }} />;
});
