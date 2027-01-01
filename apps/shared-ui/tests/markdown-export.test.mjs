import { audioExtension, audioInline, audioMime, playbackAudioMime, storedAudioMime } from "../src/lib/card-audio.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { backupDocument, documentBoundary, jsonToMarkdown } from "../src/lib/markdown-export.ts";
import { markdownToJSON } from "../src/lib/markdown-paste.ts";

const text = value => ({ type: "text", text: value });
const paragraph = (...content) => ({ type: "paragraph", content });

test("exports notes as Obsidian Markdown with Memnoter card syntax", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text("Motion")] },
      paragraph(text("Distance :: "), { type: "inlineMath", content: [text("vt")] }),
      paragraph(text("Acceleration ::: Change in velocity")),
      paragraph(text("Units are {{meters per second}}.")),
      { type: "mathBlock", content: [text(String.raw`a = \frac{v}{t}`)] },
      paragraph(text("What is required? ::list")),
      { type: "bulletList", content: [{ type: "listItem", content: [
        paragraph(text("Distance")),
        { type: "orderedList", attrs: { start: 2 }, content: [
          { type: "listItem", content: [paragraph(text("Time"))] },
        ] },
      ] }] },
      paragraph(text("::end")),
      { type: "image", attrs: { fileId: "image-id", alt: "Motion [graph]" } },
    ],
  };
  const makeImage = id => {
    assert.equal(id, "image-id");
    return "attachments/Motion (graph).png";
  };
  const markdown = jsonToMarkdown(doc, makeImage);
  assert.equal(markdown, String.raw`## Motion

Distance :: $vt$

Acceleration ::: Change in velocity

Units are {{meters per second}}.

$$
a = \frac{v}{t}
$$

What is required? ::list

- Distance

  2. Time

::end

![Motion \[graph\]](attachments/Motion%20%28graph%29.png)`);
  const imported = markdownToJSON(markdown, (path, alt) => {
    assert.equal(decodeURIComponent(path), makeImage("image-id"));
    assert.ok(alt.startsWith("Motion"));
    return { type: "image", attrs: { fileId: "image-id" } };
  });
  assert.deepEqual(imported.content[1], doc.content[1]);
  assert.deepEqual(imported.content[3], doc.content[3]);
  assert.deepEqual(imported.content[4], doc.content[4]);
  assert.equal(imported.content.at(-1).attrs.fileId, "image-id");
});

test("keeps a multiline cloze answer in a display math block", () => {
  const formula = String.raw`a = \frac{v}{t}
b = a + 1`;
  const markdown = jsonToMarkdown({ type: "doc", content: [
    { type: "mathBlock", attrs: { cloze: true }, content: [text(formula)] },
  ] }, () => "");
  assert.equal(markdown, `**Cloze answer**\n\n$$\n${formula}\n$$`);
  assert.deepEqual(markdownToJSON(markdown).content.at(-1), {
    type: "mathBlock", content: [text(formula)],
  });
});

test("preserves trailing hashes in heading text through Markdown parsing", () => {
  const heading = { type: "heading", attrs: { level: 2 }, content: [text("Version ###")] };
  const markdown = jsonToMarkdown({ type: "doc", content: [heading] }, () => "");
  assert.deepEqual(markdownToJSON(markdown).content, [heading]);
});

test("backup diff separates adjacent changes and leaves rich blocks read-only", async () => {
  const { diffBackupNote } = await import("../src/lib/backup-edit-diff.ts");
  const current = {
    type: "doc",
    content: [paragraph(text("First")), paragraph(text("Second")),
      { type: "image", attrs: { fileId: "graph", alt: "Graph", masks: [{ id: "mask" }] } }],
  };
  const hunks = diffBackupNote({
    current,
    edited: "First update\n\nSecond update\n\n![Other](attachments/graph.png)\n",
    imagePath: id => `attachments/${id}.png`,
    pdfAppendix: "",
  });
  assert.deepEqual(hunks.map(hunk => [hunk.from, hunk.to, hunk.before, hunk.after, Boolean(hunk.reason)]), [
    [0, 1, "First", "First update", false],
    [1, 2, "Second", "Second update", false],
    [2, 3, "![Graph](attachments/graph.png)", "![Other](attachments/graph.png)", true],
  ]);
});

test("edited document links do not block edits to the last paragraph", async () => {
  const { diffBackupNote } = await import("../src/lib/backup-edit-diff.ts");
  const pdfAppendix = "## Documents\n- [Slides](attachments/slides.pptx)";
  for (const appendix of [
    "## Documents\n- [New label](attachments/slides.pptx)",
    "## PDFs\n- [New label](attachments/slides.pptx)",
    "## Documents\n- [Slides](moved.pptx)\n\n- [Handout](notes.pdf)",
  ]) {
    const hunks = diffBackupNote({
      current: { type: "doc", content: [paragraph(text("Original"))] },
      edited: "Revised\n\n" + appendix, pdfAppendix, imagePath: () => "",
    });
    assert.deepEqual(hunks.map(h => [h.before, h.after, !!h.reason]), [
      ["Original", "Revised", false], [pdfAppendix, appendix, true],
    ]);
  }
});

test("document backup filenames stay stable and point at the latest revision", () => {
  for (const [kind, extension] of [["pdf", "pdf"], ["pptx", "pptx"], ["latex", "zip"], ["docx", "docx"]]) {
    assert.deepEqual(backupDocument({ id: "document", name: "Lecture", contentId: "latest", kind }),
      { name: "Lecture", filename: "document." + extension, asset_id: "latest" });
  }
});

test("renaming a Documents heading cannot pull the generated links into a paragraph", async () => {
  const { diffBackupNote } = await import("../src/lib/backup-edit-diff.ts");
  const pdfAppendix = documentBoundary + "\n## Documents\n- [Slides](attachments/slides.pptx)";
  const current = { type: "doc", content: [
    { type: "heading", attrs: { level: 2 }, content: [text("Documents")] },
    paragraph(text("Original")),
  ] };
  for (const appendix of [
    "## Documents\n- [Revised](changed.pptx)",
    documentBoundary + "\n## Course files\n- [Revised](changed.pptx)",
  ]) {
    const hunks = diffBackupNote({ current, edited: "## Reading\n\nRevised prose\n\n" + appendix, pdfAppendix, imagePath: () => "" });
    assert.deepEqual(hunks.map(h => [h.after, !!h.reason]), [
      ["## Reading", false], ["Revised prose", false], [appendix, true],
    ]);
  }
});

test("Markdown files round-trip editable prose, formatting, and objects", () => {
  const file = { file: true };
  const parse = source => markdownToJSON(source, undefined, file);
  const render = doc => jsonToMarkdown(doc, () => "", file);
  const compactText = node => {
    const children = [];
    for (const child of node.content ?? []) {
      const last = children[children.length - 1];
      if (last?.type === "text" && child.type === "text" && JSON.stringify(last.marks) === JSON.stringify(child.marks)) {
        last.text += child.text;
      } else {
        children.push(compactText(child));
      }
    }
    return node.content ? { ...node, content: children } : { ...node };
  };
  const fixtures = [
    ["# First\n\n### Skipped level\n\n## Back", ["heading", "heading", "heading"], "### Skipped level"],
    ["**Bold and _italic_** ~~strike~~ <u>underline</u> ==highlight== <mark data-color=\"green\">green</mark>", ["paragraph"], '<mark data-color="green">green</mark>'],
    ["b*oo*k and **one***two*", ["paragraph"], "b*oo*k"],
    ["Plain `inline code` and [a **link**](relative.md#title \"See title\")", ["paragraph"], "[a **link**](relative.md#title \"See title\")"],
    ["First  \nsecond → third\n\n> Quote\n> with two lines\n\n---", ["paragraph", "blockquote", "horizontalRule"], "First  \nsecond → third"],
    ["- List\n  - Nested\n\n3. Ordered\n4. Next", ["bulletList", "orderedList"], "3. Ordered"],
    ["- [ ] Todo\n- [x] Done\n  - [ ] Nested task", ["bulletList"], "- [x] Done"],
    ["| Formula | Value |\n| --- | --- |\n| $x^2$ | **bold** \\| text |", ["table"], "| $x^2$ | **bold** \\| text |"],
    ["```js\nconst text = \"```\";\n```\n\n```mermaid\ngraph LR\nA --> B\n```", ["codeBlock", "codeBlock"], "```mermaid\ngraph LR\nA --> B\n```"],
    ["The value is $x^2$.\n\n$$\nx^2 + y^2\n$$", ["paragraph", "mathBlock"], "$$\nx^2 + y^2\n$$"],
    ["<details open>\n<summary>Worked **example**</summary>\n\nThe answer is $x$.\n\n</details>", ["details"], "<summary>Worked **example**</summary>"],
    ["![Local](./figures/a%20b.png \"Caption\")\n\nBefore ![Remote](https://example.com/p.png) after.\n\n![Pasted](data:image/png;base64,AAAA)", ["image", "paragraph", "image"], "![Local](./figures/a%20b.png \"Caption\")"],
    ["A :: B\nC ::: D\n{{cloze}}\n\nPrompt ::list\n\n::end", ["paragraph", "paragraph", "paragraph"], "A :: B\nC ::: D\n{{cloze}}"],
  ];
  for (const [source, types, expected] of fixtures) {
    const doc = parse(source);
    const markdown = render(doc);
    assert.deepEqual(doc.content.map(node => node.type), types, source);
    assert.ok(markdown.includes(expected), markdown);
    assert.deepEqual(compactText(parse(markdown)), compactText(doc), markdown);
  }
});

test("Markdown file edits retain front matter, raw HTML, references, and unresolved targets", () => {
  const source = [
    "---\ncustom: [x, y]\n---",
    "<div data-unknown=\"yes\">\nSome custom markup\n</div>",
    "An <kbd>inline</kbd> [[note#anchor|alias]] %%comment%% and ![image](<assets/Missing (one).png>).",
    "[reference]: ./keep-this-path",
  ].join("\n\n");
  const options = { file: true };
  const doc = markdownToJSON(source, undefined, options);
  doc.content[2].content[0].text = "Edited ";
  const written = jsonToMarkdown(doc, () => "", options);
  assert.equal(written, source.replace("An <kbd>", "Edited <kbd>"));
  assert.equal(backupDocument({ id: "test", kind: "markdown", name: "Long.markdown", contentId: "asset" }).filename, "test.md");
});


test("Markdown files keep link definitions inside lists and block math in a summary", () => {
  const options = { file: true };
  const list = "- First\n\n  [ref]: https://example.com\n- Second";
  const doc = markdownToJSON(list, undefined, options);
  assert.match(jsonToMarkdown(doc, () => "", options), /^ {2}\[ref\]: https:\/\/example\.com$/m);
  const details = "<details>\n<summary>$$x$$</summary>\n\nBody\n\n</details>";
  const parsed = markdownToJSON(details, undefined, options);
  assert.equal(parsed.content[0].type, "markdownSource");
  assert.equal(jsonToMarkdown(parsed, () => "", options), details);
  const linked = markdownToJSON("<details>\n<summary>More</summary>\n\n[see][ref]\n\n</details>\n\n[ref]: /target", undefined, options);
  assert.match(jsonToMarkdown(linked, () => "", options), /\[see\]\(\/target\)/);
});

test("Markdown table spans and image presentation survive editing without duplicating cell content", () => {
  const options = { file: true };
  const doc = { type: "doc", content: [
    { type: "table", attrs: { alignment: "right" }, content: [
      { type: "tableRow", attrs: { height: 66 }, content: [
        { type: "tableHeader", attrs: { colspan: 2, rowspan: 1, colwidth: [135, 140] }, content: [paragraph(text("Title"))] },
      ] },
      { type: "tableRow", content: [
        { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [paragraph(text("Before")), paragraph(text("After"))] },
        { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "image", attrs: {
          src: "missing.png", alt: "Diagram", title: null, width: 90, height: 45, caption: "A small diagram",
        } }] },
      ] },
    ] },
  ] };
  const markdown = jsonToMarkdown(doc, () => "", options);
  assert.match(markdown, /\| Before<br><br>After \| !\[Diagram\]\(missing\.png\)/);
  assert.deepEqual(markdownToJSON(markdown, undefined, options), doc);
});

test("audio uses a release-compatible storage type and Markdown links playable files", () => {
  for (const [extension, type] of [
    ["mp3", "audio/mpeg"], ["m4a", "audio/mp4"], ["ogg", "audio/ogg"],
    ["wav", "audio/wav"], ["flac", "audio/flac"],
  ]) {
    assert.equal(audioMime(`CLIP.${extension.toUpperCase()}`), type);
    const stored = storedAudioMime(type);
    assert.match(stored, /^image\/x-memnoter-audio\+/);
    assert.equal(playbackAudioMime(stored), type);
    assert.equal(audioExtension(stored), extension);
  }
  assert.equal(audioMime("bad.constructor"), undefined);
  assert.equal(playbackAudioMime("image/x-memnoter-audio+html"), undefined);
  assert.equal(playbackAudioMime("image/png"), undefined);
  const note = { type: "doc", content: [{ type: "paragraph", content: [
    ...audioInline("sound-id", "Sound [one].mp3", "audio/mpeg"), text(" :: Listen"),
  ] }] };
  assert.equal(jsonToMarkdown(note, id => `attachments/${id}.mp3`),
    "[Sound \\[one\\].mp3](attachments/sound-id.mp3) :: Listen");
});

test("Markdown file export keeps source separators for adjacent blocks and uses blank lines for new boundaries", () => {
  const source = "---\ntag: draft\n---\n \t\n\n# Title\nFirst\n\n\nSecond\n\nThird";
  const originals = new Map();
  let previous;
  const doc = markdownToJSON(source, undefined, {
    file: true,
    onSourceBlock(node, markdown, separator) {
      originals.set(node, { markdown, separator, previous });
      previous = node;
    },
  });
  const options = {
    file: true,
    sourceForBlock: node => originals.get(node)?.markdown,
    separatorForBlocks(left, right) {
      const original = originals.get(right);
      return original?.previous === left ? original.separator : undefined;
    },
  };
  assert.equal(jsonToMarkdown(doc, () => "", options), source);

  const edited = { ...doc, content: doc.content.filter(node => node.content?.[0]?.text !== "First") };
  assert.equal(jsonToMarkdown(edited, () => "", options), "---\ntag: draft\n---\n \t\n\n# Title\n\nSecond\n\nThird");
});

test("a backup edit does not silently drop a list's bullet style", async () => {
  const { diffBackupNote } = await import("../src/lib/backup-edit-diff.ts");
  const list = bulletStyle => ({ type: "doc", content: [{ type: "bulletList", attrs: { bulletStyle }, content: [
    { type: "listItem", content: [paragraph(text("One"))] }] }] });
  const blocked = style => diffBackupNote({ current: list(style), edited: "- Two\n", imagePath: id => id, pdfAppendix: "" })
    .map(hunk => Boolean(hunk.reason));
  assert.deepEqual(blocked(null), [false]);
  assert.deepEqual(blocked("dash"), [true]);
});
