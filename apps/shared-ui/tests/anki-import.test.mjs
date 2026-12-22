import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "@tiptap/core";
import { editorExtensions } from "./support/editor.mjs";
import { audioLabel, AUDIO_FALLBACK } from "../src/lib/card-audio.ts";
import { extractCards } from "../src/lib/cards.ts";
import { htmlToLines, joinLines } from "../src/lib/anki-html.ts";
import { defaultSelection, deckTree, prepareAnkiImport } from "../src/lib/anki-import.ts";

const decks = [
  ["Default", 0], ["Computer Science", 0], ["Computer Science::Year 1", 0],
  ["Computer Science::Year 1::COMP0002", 0], ["Computer Science::Year 1::COMP0002::Haskell", 3], ["Computer Science::Year 1::COMP0002::C", 2],
  ["Computer Science::Year 1::COMP0003", 4], ["Computer Science::Year 1::COMP0003::Proofs", 1],
  ["Computer Science::Year 1::COMP0147", 0], ["Computer Science::Year 1::COMP0147::Chapter 10", 1], ["Computer Science::Year 1::COMP0147::Chapter 2", 1],
].map(([name, cardCount], index) => ({ id: index + 1, name, cardCount }));
const idOf = name => decks.find(deck => deck.name === name).id;

test("modules default to the level where the deck tree branches, with the deck above as the folder", () => {
  const { roles, folders } = defaultSelection(decks);
  assert.deepEqual(Object.entries(roles).filter(([, role]) => role === "module").map(([key]) => key), [
    "Computer Science::Year 1::COMP0002", "Computer Science::Year 1::COMP0003", "Computer Science::Year 1::COMP0147",
  ]);
  assert.equal(roles["Computer Science::Year 1::COMP0002::Haskell"], "heading");
  assert.equal(roles["Computer Science::Year 1::COMP0003::Proofs"], "heading");
  assert.equal(roles["Computer Science"], "skip");
  assert.equal(roles.Default, "skip");
  assert.deepEqual([...new Set(Object.values(folders))], ["Year 1"]);
});

test("a single chain of decks makes its first deck with cards the only module, with no folder", () => {
  const { roles, folders } = defaultSelection([{ id: 1, name: "A", cardCount: 0 }, { id: 2, name: "A::B", cardCount: 2 }, { id: 3, name: "A::B::C", cardCount: 1 }]);
  assert.deepEqual(roles, { A: "skip", "A::B": "module", "A::B::C": "heading" });
  assert.deepEqual(folders, { "A::B": "A" });
  assert.deepEqual(defaultSelection([{ id: 1, name: "Empty", cardCount: 0 }]).roles, { Empty: "skip" });
});

test("decks sort naturally and missing parent decks are filled in", () => {
  const tree = deckTree([{ id: 1, name: "X::Chapter 10", cardCount: 1 }, { id: 2, name: "X::Chapter 2", cardCount: 1 }]);
  assert.deepEqual(tree[0].children.map(node => node.name), ["Chapter 2", "Chapter 10"]);
  assert.equal(tree[0].total, 2);
});

test("HTML flattens to lines, math nodes and links without losing text", () => {
  const { lines, images, sounds } = htmlToLines(
    '<b>Bold</b> and <i>it</i>&nbsp;\\(x &lt; y\\)<br><ol><li>One</li><li>Two<ul><li>Sub</li></ul></li></ol>' +
    '<pre><code class="language-c">int a;\n  return a;</code></pre><img src="a b.png" alt="pic"> [sound:x.mp3]<a href="https://x.dev">link</a>');
  const plain = lines.map(line => line.map(node => node.type === "inlineMath" ? `$${node.content[0].text}$` : node.text).join("").replace(/ /g, "~"));
  assert.deepEqual(plain, ["Bold and it $x < y$", "1. One", "2. Two", "~~- Sub", "int a;", "  return a;", "link"]);
  assert.deepEqual(images, [{ src: "a b.png", alt: "pic" }]);
  assert.deepEqual(sounds, ["x.mp3"]);
  assert.deepEqual(lines[0][0].marks, [{ type: "bold" }]);
  assert.deepEqual(lines[4][0].marks, [{ type: "code" }]);
  assert.deepEqual(lines[6][0].marks, [{ type: "link", attrs: { href: "https://x.dev" } }]);
  assert.equal(joinLines([[{ type: "text", text: "a" }], [{ type: "text", text: "b" }]]).map(node => node.type).join(), "text,hardBreak,text");
});

test("unknown tags with inherited names keep their text without adding marks", () => {
  for (const tag of ["constructor", "__proto__"]) {
    const { lines } = htmlToLines(`<${tag}><b>Example</b></${tag}>`);
    assert.deepEqual(lines, [[{ type: "text", text: "Example", marks: [{ type: "bold" }] }]]);
  }
});

function editorFor(document) {
  // As the real import does: the editor assigns card identities on setContent.
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: { type: "doc", content: [{ type: "paragraph" }] } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  editor.commands.setContent(document);
  editor.state.doc.check();
  return editor;
}
const mask = (id, x) => ({ id, shape: "rectangle", x, y: 0.1, width: 0.2, height: 0.2 });
const basic = (deckName, front, back, extra = {}) => ({ noteId: Math.random(), deckId: idOf(deckName), notetype: "Basic", kind: "basic", front, back, extra: "", reversed: false, ...extra });
const pkg = {
  decks,
  media: ["pic.png", "diagram.svg", "scan.jpg"],
  warnings: ["1 note of type Lonely can't be imported."],
  items: [
    basic("Computer Science::Year 1::COMP0002::Haskell", "What is <b>map</b>?", "<ol><li>Applies f</li><li>to each</li></ol>"),
    basic("Computer Science::Year 1::COMP0002::Haskell", "Reversible", "Both ways", { reversed: true }),
    basic("Computer Science::Year 1::COMP0002::C", "Use std::vector? {{ x }}", "Yes<br>\\(a::b\\)", { extra: "Remember <i>this</i>" }),
    basic("Computer Science::Year 1::COMP0002::C", "Sees picture", '<img src="pic.png">'),
    basic("Computer Science::Year 1::COMP0002::C", "Bad pictures", '<img src="diagram.svg"><img src="gone.png">https://x'),
    basic("Computer Science::Year 1::COMP0002::C", "", "no front"),
    { noteId: 1, deckId: idOf("Computer Science::Year 1::COMP0003"), notetype: "Cloze", kind: "cloze", text: "If \\(f\\) is differentiable, then {{c1::f is continuous}} and {{c2::so is g::hint}}", extra: "Extra :: info" },
    { noteId: 2, deckId: idOf("Computer Science::Year 1::COMP0003::Proofs"), notetype: "IO", kind: "occlusion", image: "scan.jpg", header: "Header", extra: "", masks: [mask("a", 0.1), mask("b", 0.4), { ...mask("c", 0.7), group: "b" }] },
    { noteId: 3, deckId: idOf("Computer Science::Year 1::COMP0003::Proofs"), notetype: "IO", kind: "occlusion", image: "missing.jpg", header: "", extra: "", masks: [mask("a", 0.1)] },
    { noteId: 4, deckId: idOf("Computer Science::Year 1::COMP0147::Chapter 2"), notetype: "Lonely", kind: "unsupported" },
  ],
};
const selection = defaultSelection(decks);

test("modules convert to documents the real editor accepts, with the cards that were written", () => {
  const plan = prepareAnkiImport(pkg, selection);
  assert.deepEqual(plan.modules.map(module => [module.name, module.folder, module.cards]), [["COMP0002", "Year 1", 6], ["COMP0003", "Year 1", 4]]);
  assert.deepEqual(plan.images, ["pic.png", "scan.jpg"]);

  const c0002 = editorFor(plan.modules[0].document);
  try {
    const headings = [];
    c0002.state.doc.forEach(node => { if (node.type.name === "heading") headings.push([node.attrs.level, node.textContent]); });
    assert.deepEqual(headings, [[1, "C"], [1, "Haskell"]]);
    const cards = extractCards(c0002.state.doc);
    assert.deepEqual(cards.map(card => [card.kind, card.section.join("/")]), [
      ["basic", "C"], ["basic", "C"], ["basic", "C"],
      ["basic", "Haskell"], ["basic", "Haskell"], ["basic", "Haskell"],
    ]);
    const text = segments => segments.map(segment => segment.type === "math" ? `$${segment.tex}$` : segment.type === "break" ? "\n" : segment.text ?? "").join("");
    const [firstC] = cards;
    assert.equal(text(firstC.front), "Use std::vector? {​{ x }}", "colons and braces in the question stay prose");
    assert.equal(text(firstC.back), "Yes\n$a::b$\n\nRemember this");
    const map = cards.find(card => text(card.front) === "What is map?");
    assert.equal(text(map.back), "1. Applies f\n2. to each");
    assert.deepEqual(cards.filter(card => card.id.endsWith(":reverse")).length, 1);
    const images = [];
    c0002.state.doc.descendants(node => { if (node.type.name === "inlineImage") images.push(node.attrs.fileId); });
    assert.deepEqual(images, ["pic.png"]);
    assert.equal(text(cards[1].back).trimEnd(), "(image)");
    assert.deepEqual(cards[1].back.at(-1), { type: "image", fileId: "pic.png", alt: "" });
  } finally { c0002.destroy(); }

  const c0003 = editorFor(plan.modules[1].document);
  try {
    const cards = extractCards(c0003.state.doc);
    assert.deepEqual(cards.map(card => card.kind), ["cloze", "cloze", "occlusion", "occlusion"]);
    assert.equal(cards[0].back.find(segment => segment.type === "cloze").children[0].text, "f is continuous");
    assert.deepEqual(cards.slice(2).map(card => card.section), [["Proofs"], ["Proofs"]], "masks joined by group are one card");
    const image = [];
    c0003.state.doc.descendants(node => { if (node.type.name === "image") image.push(node.attrs); });
    assert.equal(image.length, 1);
    assert.equal(image[0].fileId, "scan.jpg");
    assert.equal(image[0].masks.length, 3);
  } finally { c0003.destroy(); }
});

test("warnings explain what could not come across and unselected decks stay out", () => {
  const plan = prepareAnkiImport(pkg, selection);
  assert.deepEqual(plan.warnings, [
    "1 note of type Lonely can't be imported.",
    "Images in SVG format can't be imported.",
    "An image the notes refer to is missing from the package.",
    "A card with an empty front or back was skipped.",
    "An image with hidden regions is missing from the package.",
    "COMP0147 has no cards that could be imported, so it was left out.",
  ]);
  const only = prepareAnkiImport(pkg, { roles: { ...selection.roles, "Computer Science::Year 1::COMP0003": "skip" }, names: { "Computer Science::Year 1::COMP0002": " Programming " }, folders: { "Computer Science::Year 1::COMP0002": null } });
  assert.deepEqual(only.modules.map(module => [module.name, module.folder]), [["Programming", null]]);
});

test("merge puts a subdeck's cards in its parent's section and heading levels nest", () => {
  const roles = { ...selection.roles, "Computer Science::Year 1::COMP0002::C": "merge", "Computer Science::Year 1::COMP0002::Haskell": "heading" };
  const plan = prepareAnkiImport(pkg, { roles });
  const doc = plan.modules[0].document.content;
  assert.equal(doc[0].type, "paragraph", "merged cards come before the headings");
  assert.deepEqual(doc.filter(node => node.type === "heading").map(node => node.content[0].text), ["Haskell"]);
  const nested = prepareAnkiImport({ ...pkg, decks: [...decks, { id: 99, name: "Computer Science::Year 1::COMP0002::Haskell::Monads", cardCount: 1 }], items: [...pkg.items, { ...basic("Computer Science::Year 1::COMP0002::Haskell", "Q", "A"), deckId: 99 }] },
    { roles: { ...selection.roles, "Computer Science::Year 1::COMP0002::Haskell::Monads": "heading" } });
  assert.deepEqual(nested.modules[0].document.content.filter(node => node.type === "heading").map(node => [node.attrs.level, node.content[0].text]), [[1, "C"], [1, "Haskell"], [2, "Monads"]]);
});

test("joined clozes and supplied identities survive the real editor and map Anki templates", () => {
  const schedule = { kind: "new", suspended: false, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, reviews: [] };
  const source = { decks: [{ id: 1, name: "Deck", cardCount: 5 }], media: ["scan.jpg"], warnings: [], items: [
    { noteId: 1, deckId: 1, notetype: "Cloze", kind: "cloze", text: "{{c3::a}} and {{c3::b}} then {{c8::c}}", extra: "", cards: [{ ...schedule, ord: 2 }, { ...schedule, ord: 7 }] },
    { noteId: 2, deckId: 1, notetype: "Basic", kind: "basic", front: "Q", back: "A", extra: "", reversed: true, cards: [{ ...schedule, ord: 0 }, { ...schedule, ord: 1 }] },
    { noteId: 3, deckId: 1, notetype: "IO", kind: "occlusion", image: "scan.jpg", header: "", extra: "", masks: [mask("a", 0.1), { ...mask("b", 0.4), group: "a" }], cards: [{ ...schedule, ord: 0, mask: "a" }] },
  ] };
  const plan = prepareAnkiImport(source, defaultSelection(source.decks));
  const module = plan.modules[0];
  const editor = editorFor(module.document);
  try {
    const cards = extractCards(editor.state.doc);
    assert.equal(cards.length, 5);
    assert.deepEqual(cards.map(c => c.id), module.histories.map(h => h.cardId));
    assert.equal(module.histories[0].anki.ord, 2);
    assert.ok(cards[0].id.endsWith(":c1"));
    assert.ok(cards[1].id.endsWith(":c3"));
    assert.equal(cards.filter(c => c.kind === "cloze").length, 2);
  } finally { editor.destroy(); }
});

test("a cloze blank holding only an image does not shift the other blanks' histories", () => {
  const schedule = { kind: "new", suspended: false, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, reviews: [] };
  const source = { decks: [{ id: 1, name: "Deck", cardCount: 2 }], media: ["pic.png"], warnings: [], items: [
    { noteId: 1, deckId: 1, notetype: "Cloze", kind: "cloze", text: '{{c1::<img src="pic.png">}} and {{c2::text answer}}', extra: "", cards: [{ ...schedule, ord: 0 }, { ...schedule, ord: 1 }] },
  ] };
  const module = prepareAnkiImport(source, defaultSelection(source.decks)).modules[0];
  assert.deepEqual(module.histories.map(h => h.anki.ord), [0, 1]);
  const editor = editorFor(module.document);
  try {
    const cards = extractCards(editor.state.doc);
    assert.deepEqual(cards.map(card => card.id), module.histories.map(history => history.cardId));
    const answer = cards[0].back.find(segment => segment.type === "cloze");
    assert.equal(answer.children.find(segment => segment.type === "image").fileId, "pic.png");
  } finally { editor.destroy(); }
});

test("TeX clozes keep nested groups and escaped braces, and ambiguous formulas stay intact", () => {
  const ambiguous = String.raw`{{c3::\frac{x}{y}} + z`;
  const source = {
    decks: [{ id: 1, name: "Math", cardCount: 3 }], media: [], warnings: [],
    items: [{
      noteId: 1, deckId: 1, notetype: "Cloze", kind: "cloze",
      text: String.raw`\(x + {{c1::\frac{1}{\sqrt{x}} + y}}\); \(\text{before {{c2::\{x\}::hint}}} + y\); \(${ambiguous}\).`,
      extra: "",
      cards: [0, 1, 2].map(ord => ({ kind: "new", suspended: false, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, reviews: [], ord })),
    }],
  };
  const plan = prepareAnkiImport(source, defaultSelection(source.decks));
  assert.equal(plan.cards, 0);
  assert.equal(plan.skippedCards, 3);
  assert.match(plan.warnings.join("\n"), /ambiguous cloze in a formula was left out/);
  const editor = editorFor(plan.modules[0].document);
  try {
    const formulas = [];
    editor.state.doc.descendants(node => { if (node.type.name === "inlineMath") formulas.push(node.textContent); });
    assert.deepEqual(formulas, [String.raw`x + \frac{1}{\sqrt{x}} + y`, String.raw`\text{before \{x\}} + y`, ambiguous]);
    assert.match(editor.state.doc.textContent, /Blank 2 hint: hint/);
  } finally { editor.destroy(); }
});

test("whole inline formulas become clozes and partial formulas retain their text", () => {
  const schedule = { kind: "new", suspended: false, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, reviews: [] };
  const source = {
    decks: [{ id: 1, name: "Math", cardCount: 3 }], media: [], warnings: [],
    items: [{
      noteId: 1, deckId: 1, notetype: "Cloze", kind: "cloze",
      text: String.raw`Find \( {{c3::\frac{x}{y}}} \); \( {{c4::a}} + b \); and {{c5::explain}}.`,
      extra: "", cards: [2, 3, 4].map(ord => ({ ...schedule, ord })),
    }],
  };
  const plan = prepareAnkiImport(source, defaultSelection(source.decks));
  assert.equal(plan.cards, 2);
  assert.equal(plan.skippedCards, 1);
  assert.match(plan.warnings.join("\n"), /hid part of a formula was skipped/);
  const module = plan.modules[0];
  const editor = editorFor(module.document);
  try {
    const cards = extractCards(editor.state.doc);
    assert.deepEqual(cards.map(card => card.id), module.histories.map(history => history.cardId));
    assert.deepEqual(module.histories.map(history => history.anki.ord), [2, 4]);
    assert.ok(cards[0].front.some(segment => segment.type === "blank"));
    assert.ok(cards[0].front.some(segment => segment.type === "math" && segment.tex === "a + b"));
    const answer = cards[0].back.find(segment => segment.type === "cloze");
    assert.deepEqual(answer.children, [{ type: "math", tex: "\\frac{x}{y}" }]);
  } finally { editor.destroy(); }
  const partialOnly = prepareAnkiImport({
    ...source,
    decks: [{ ...source.decks[0], cardCount: 1 }],
    items: [{ ...source.items[0], text: "\\( {{c4::a}} + b \\)", cards: [{ ...schedule, ord: 3 }] }],
  }, defaultSelection(source.decks));
  assert.equal(partialOnly.cards, 0);
  assert.equal(partialOnly.skippedCards, 1);
  assert.equal(partialOnly.modules[0].document.content[0].content[0].content[0].text, "a + b");
});

test("large modules split at card boundaries and keep their headings and review histories", () => {
  const decks = [{ id: 1, name: "Course", cardCount: 1999 }, { id: 2, name: "Course::Chapter", cardCount: 3 }];
  const schedule = ord => ({ ord, kind: "new", due: null, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, suspended: false, reviews: [] });
  const item = (noteId, deckId, reversed = false) => ({
    noteId, deckId, kind: "basic", notetype: "Basic", front: `Question ${noteId}`, back: "Answer", extra: "", reversed,
    cards: reversed ? [schedule(0), schedule(1)] : [schedule(0)],
  });
  const source = { decks, media: [], warnings: [], items: [
    ...Array.from({ length: 1999 }, (_, index) => item(index, 1)), item(1999, 2, true), item(2000, 2),
  ] };
  const selection = defaultSelection(decks);
  const split = prepareAnkiImport(source, selection);
  assert.deepEqual(split.modules.map(module => [module.cards, module.histories.length]), [[1999, 1999], [3, 3]]);
  const second = split.modules[1];
  assert.equal(second.document.content[0].content[0].text, "Chapter");
  const reversed = second.document.content[1].attrs.cardId;
  assert.deepEqual(second.histories.slice(0, 2).map(history => history.cardId), [reversed, `${reversed}:reverse`]);
  assert.equal(new Set(split.modules.flatMap(module => module.histories.map(history => history.cardId))).size, 2002);

  const single = prepareAnkiImport(source, { ...selection, splitLargeDecks: false });
  assert.deepEqual(single.modules.map(module => [module.cards, module.histories.length]), [[2002, 2002]]);
});

test("deck names shared with Object.prototype use only explicit overrides", () => {
  const decks = ["constructor", "toString", "__proto__"].map((name, index) => ({ id: index + 1, name, cardCount: 1 }));
  const source = { decks, media: [], warnings: [], items: decks.map(({ id }) => ({
    noteId: id, deckId: id, kind: "basic", notetype: "Basic", front: "Question", back: "Answer", extra: "", reversed: false, cards: [],
  })) };
  const selection = defaultSelection(decks);
  const { modules } = prepareAnkiImport(source, {
    ...selection,
    names: { ["__proto__"]: "Renamed" },
    folders: { toString: "Course" },
  });
  assert.deepEqual(modules.map(({ key, name, folder }) => [key, name, folder]).sort(), [
    ["__proto__", "Renamed", null], ["constructor", "constructor", null], ["toString", "toString", "Course"],
  ]);
});

test("images in Notes, Header and Back Extra survive even without accompanying text", () => {
  const source = {
    decks: [{ id: 1, name: "Course", cardCount: 2 }], media: ["notes.png", "scan.jpg", "header.png", "extra.png"], warnings: [],
    items: [
      { noteId: 1, deckId: 1, kind: "basic", front: "Q", back: "A", extra: '<img src="notes.png">', reversed: false },
      { noteId: 2, deckId: 1, kind: "occlusion", image: "scan.jpg", masks: [mask("a", 0.1)],
        header: '<img src="header.png">', extra: '<img src="extra.png">', cards: [{ ord: 0, mask: "a" }] },
    ],
  };
  const plan = prepareAnkiImport(source, defaultSelection(source.decks));
  const module = plan.modules[0];
  assert.deepEqual(plan.images, source.media);
  assert.deepEqual(module.document.content.filter(node => node.type === "image").map(node => node.attrs.fileId), source.media.slice(1));
  const editor = editorFor(module.document);
  try {
    const cards = extractCards(editor.state.doc);
    assert.equal(cards.length, 2);
    assert.deepEqual(cards[0].back.at(-1), { type: "image", fileId: "notes.png", alt: "" });
    assert.equal(cards[1].id, module.histories[0].cardId);
  } finally { editor.destroy(); }
});

test("basic imports keep pictures and sound in order on both faces and warn about missing media", () => {
  const decks = [{ id: 1, name: "Media", cardCount: 2 }];
  const front = 'Look at <img src="front%20view.png" alt="Front view"> [sound:front.mp3] and name it.';
  const back = 'Answer <img src="back.jpg" alt="Back view"><img src="missing.png"> [sound:missing.mp3]';
  const source = { decks, media: ["front view.png", "back.jpg", "front.mp3"], warnings: [], items: [
    { noteId: 1, deckId: 1, kind: "basic", front, back, extra: "", reversed: true },
  ] };
  const plan = prepareAnkiImport(source, defaultSelection(decks));
  assert.deepEqual(plan.images, ["front view.png", "front.mp3", "back.jpg"]);
  assert.deepEqual(plan.warnings, [
    "An image the notes refer to is missing from the package.",
    "An audio file the notes refer to is missing from the package.",
  ]);
  const editor = editorFor(plan.modules[0].document);
  try {
    const [forward, reverse] = extractCards(editor.state.doc);
    assert.deepEqual(forward.front, [
      { type: "text", text: "Look at " },
      { type: "image", fileId: "front view.png", alt: "Front view" },
      { type: "text", text: " " },
      { type: "image", fileId: "front.mp3", alt: "memnoter-audio:mpeg:front.mp3" },
      { type: "text", text: " and name it." },
    ]);
    assert.deepEqual(forward.back.at(-1), { type: "image", fileId: "back.jpg", alt: "Back view" });
    assert.deepEqual(reverse.front, forward.back);
    assert.deepEqual(reverse.back, forward.front);
    assert.deepEqual(plan.modules[0].document.content.map(block => block.type), ["paragraph"]);
  } finally { editor.destroy(); }
});

test("the import summary reports image occlusion audio preserved in the note", () => {
  const decks = [{ id: 1, name: "Listening", cardCount: 1 }];
  const media = ["scan.jpg", "header.mp3", "extra.ogg"];
  const plan = prepareAnkiImport({ decks, media, warnings: [], items: [
    { noteId: 1, deckId: 1, kind: "occlusion", image: "scan.jpg", masks: [mask("a", 0.1)],
      header: "[sound:header.mp3]", extra: "[sound:extra.ogg]", cards: [{ ord: 0, mask: "a" }] },
  ] }, defaultSelection(decks));
  assert.deepEqual(plan.warnings, ["Image occlusion audio from Header or Back Extra stayed in the note."]);
  assert.deepEqual(plan.images, media);
  const editor = editorFor(plan.modules[0].document);
  try {
    const audio = [];
    editor.state.doc.descendants(node => {
      if (audioLabel(node.attrs.alt)) audio.push(node.attrs.fileId);
    });
    assert.deepEqual(audio, media.slice(1));
    assert.equal(extractCards(editor.state.doc)[0].kind, "occlusion");
  } finally { editor.destroy(); }
});

test("a selected deck imports only its own directions, blanks and masks with their schedules", () => {
  const cards = [{ ord: 0, deckId: 1 }, { ord: 1, deckId: 2 }];
  const source = {
    decks: [{ id: 1, name: "A", cardCount: 3 }, { id: 2, name: "B", cardCount: 3 }], media: ["scan.jpg"], warnings: [],
    items: [
      { noteId: 1, deckId: 1, kind: "basic", front: "Q", back: "A", extra: "", reversed: true, cards },
      { noteId: 2, deckId: 1, kind: "cloze", text: "{{c1::one}} then {{c2::two}}", extra: "", cards },
      { noteId: 3, deckId: 1, kind: "occlusion", image: "scan.jpg", header: "", extra: "",
        masks: [mask("a", 0.1), mask("b", 0.4), { ...mask("c", 0.7), group: "b" }],
        cards: [{ ...cards[0], mask: "a" }, { ...cards[1], mask: "b" }] },
    ],
  };
  for (const target of source.decks) {
    const plan = prepareAnkiImport(source, { roles: { [target.name]: "module" } });
    assert.equal(plan.modules.length, 1);
    const module = plan.modules[0];
    assert.equal(module.cards, 3);
    assert.equal(module.name, target.name);
    assert.ok(module.histories.every(history => history.anki.deckId === target.id));
    const editor = editorFor(module.document);
    try {
      const extracted = extractCards(editor.state.doc);
      assert.equal(extracted.length, 3);
      assert.deepEqual(extracted.map(c => c.id), module.histories.map(h => h.cardId));
      assert.equal(extracted[0].front[0].text, target.id === 1 ? "Q" : "A");
      assert.equal(extracted[1].back.find(s => s.type === "cloze").children[0].text, target.id === 1 ? "one" : "two");
      assert.equal(module.document.content.at(-1).attrs.masks.length, target.id);
    } finally { editor.destroy(); }
  }
});

test("audio-only and cloze Anki fields keep playable media on the right side", () => {
  const decks = [{ id: 1, name: "Listening", cardCount: 2 }];
  const plan = prepareAnkiImport({
    decks, warnings: [], media: ["one.mp3", "two.m4a", "three.ogg", "four.wav", "diagram.png"],
    items: [
      { noteId: 1, deckId: 1, kind: "basic", front: "[sound:one.mp3]",
        back: '<audio><source src="missing.mp3"><source src="two.m4a"></audio>', extra: "", reversed: false },
      { noteId: 2, deckId: 1, kind: "cloze", text: "[sound:one.mp3] {{c1::[sound:three.ogg]}}",
        extra: '[sound:four.wav]<img src="diagram.png">' },
    ],
  }, defaultSelection(decks));
  assert.deepEqual(plan.warnings, []);
  assert.deepEqual(plan.images, ["one.mp3", "two.m4a", "three.ogg", "four.wav", "diagram.png"]);
  const editor = editorFor(plan.modules[0].document);
  try {
    const [basicCard, clozeCard] = extractCards(editor.state.doc);
    const sources = segments => segments.flatMap(segment => segment.type === "image" ? [segment.fileId]
      : segment.type === "cloze" ? sources(segment.children) : []);
    assert.deepEqual(sources(basicCard.front), ["one.mp3"]);
    assert.deepEqual(sources(basicCard.back), ["two.m4a"]);
    assert.equal(audioLabel(basicCard.back[0].alt).mime, "audio/mp4");
    assert.equal(basicCard.front.length, 1, "the released fallback never appears on the new face");
    assert.ok(editor.state.doc.textContent.includes(AUDIO_FALLBACK + " :: " + AUDIO_FALLBACK),
      "both faces still have text in a released editor");
    assert.deepEqual(sources(clozeCard.front), ["one.mp3"]);
    assert.deepEqual(sources(clozeCard.back), ["one.mp3", "three.ogg", "four.wav", "diagram.png"]);
  } finally { editor.destroy(); }
});

test("only unimported siblings enter the plan, and extra fields and hints stay readable", () => {
  const decks = [{ id: 1, name: "Study", cardCount: 4 }];
  const state = { kind: "new", suspended: false, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, reviews: [] };
  const items = [
    { noteId: 1, deckId: 1, kind: "basic", reversed: true, front: "Question", back: "Answer",
      extra: "Sources: <b>chapter four</b>", cards: [{ ...state, guid: "qa", ord: 0 }, { ...state, guid: "qa", ord: 1 }] },
    { noteId: 2, deckId: 1, kind: "cloze", text: "The {{c1::P wave::<i>first wave</i>}} precedes {{c2::QRS}}",
      extra: "Notes: ECG lead II", cards: [{ ...state, guid: "ecg", ord: 0 }, { ...state, guid: "ecg", ord: 1 }] },
  ];
  const plan = prepareAnkiImport({ decks, items, media: [], warnings: [] }, {
    ...defaultSelection(decks), skipSourceKeys: [JSON.stringify(["anki", "qa", 0])],
  });
  assert.equal(plan.duplicateCards, 1);
  assert.equal(plan.cards, 3);
  const editor = editorFor(plan.modules[0].document);
  try {
    assert.match(editor.state.doc.textContent, /Sources: chapter four/);
    assert.match(editor.state.doc.textContent, /Blank 1 hint: first wave.*Notes: ECG lead II/);
    const [reverse, cloze] = extractCards(editor.state.doc);
    assert.equal(reverse.front[0].text, "Answer");
    assert.equal(cloze.back.find(segment => segment.type === "cloze").children[0].text, "P wave");
  } finally { editor.destroy(); }
});
