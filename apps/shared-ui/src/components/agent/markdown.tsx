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
  return <div className="space-y-2 wrap-break-word [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:p-0 [&_table]:block [&_table]:overflow-x-auto [&_td]:pr-3 [&_th]:pr-3 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5"
    dangerouslySetInnerHTML={{ __html: render(text) }} />;
});
