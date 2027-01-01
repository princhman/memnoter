import assert from "node:assert/strict";
import { test } from "node:test";
import { renderReplyMarkdown } from "../src/lib/agent-markdown.ts";

test("chat renders math tokens inside Markdown and leaves private-use text alone", () => {
  const html = renderReplyMarkdown("Literal \uE0000\uE001, **$x_1$**, $ 42 $, and $$y^2$$.");
  assert.ok(html.includes("Literal \uE0000\uE001"));
  assert.match(html, /<strong><span class="katex">/);
  assert.match(html, /<annotation encoding="application\/x-tex"> 42 <\/annotation>/);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 1);
  assert.match(renderReplyMarkdown("$$\na\n\n+b\n$$"), /class="katex-display"/);
});

test("chat leaves code and escaped dollars literal and keeps external content inert", () => {
  const html = renderReplyMarkdown([
    "``a ` $x$`` and \\$x\\$",
    "",
    "~~~",
    "$y$",
    "~~~",
    "",
    "    $z$",
    "",
    '<img src="https://example.com/raw"> ![pic](https://example.com/img)',
    "[link](https://example.com/link) <https://example.com/auto>",
    "",
    "[ref]: https://example.com/ref",
    "",
    "[ref] $w$",
  ].join("\n"));
  assert.equal((html.match(/class="katex"/g) ?? []).length, 1);
  assert.match(html, /<code>a ` \$x\$<\/code> and \$x\$/);
  assert.match(html, /<code>\$y\$\n<\/code>/);
  assert.match(html, /<code>\$z\$\n<\/code>/);
  assert.match(html, /&lt;img src=/);
  assert.doesNotMatch(html, /<(?:img|a)\b/);
});
