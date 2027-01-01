import MarkdownIt from "markdown-it";
import { renderLatex } from "./latex-render";
import { installMarkdownMath } from "./markdown-math";

// The reply can quote untrusted notes, so no HTML, and nothing that loads or
// leads anywhere: a picture or link address could carry note text away.
const markdown = new MarkdownIt({ html: false, breaks: true }).disable(["image", "link", "autolink", "reference"]);

installMarkdownMath(markdown, { chat: true });
markdown.renderer.rules.obsidian_math_inline = (tokens, index) => renderLatex(tokens[index].content);
markdown.renderer.rules.obsidian_math_display = (tokens, index) => renderLatex(tokens[index].content, true);
markdown.renderer.rules.obsidian_math_block = (tokens, index) => `<p>${renderLatex(tokens[index].content, true)}</p>\n`;

export function renderReplyMarkdown(text: string) {
  return markdown.render(text);
}
