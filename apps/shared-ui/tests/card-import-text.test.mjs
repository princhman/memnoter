import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { editorExtensions } from "./support/editor.mjs";
import { parseCardTable, planCardTable, planRemNote, readDelimited } from "../src/lib/card-import-text.ts";
import { extractCards } from "../src/lib/cards.ts";

const schema = getSchema(editorExtensions({ collaborative: false }));
const docs = module => schema.nodeFromJSON(module.document);

test("Anki plain-text headers retain deck paths, formatted text and nested tags", () => {
  const source = '\uFEFF#separator:Tab\r\n#html:true\r\n#deck column:1\r\n#tags column:4\r\n'
    + 'Med::Heart\t"<b>Q</b>"\t"A<br>next"\t"medicine::heart leech"\r\nMed::Lung\tQ2\tA2\ttag';
  const table = parseCardTable(source);
  assert.deepEqual(table.mapping, ["ignore", "question", "answer", "tags"]);
  const { plan, cards } = planCardTable(table, table.mapping, table.header, "Export.txt", "csv");
  assert.deepEqual(plan.modules.map(module => [module.name, module.folder]), [["Heart", "Med"], ["Lung", "Med"]]);
  assert.deepEqual(cards[0], { question: "Q", answer: "A\nnext", tags: ["medicine::heart", "leech"] });
  const [card] = extractCards(docs(plan.modules[0]));
  assert.equal(card.front[0].marks[0], "bold");
  assert.equal(card.id, plan.modules[0].histories[0].cardId);
});

test("quoted multiline fields, UTF-8 BOM, edited mappings and 30,000 rows", () => {
  assert.deepEqual(readDelimited('"a","x\r\ny","with ""quotes"""\r\n', ","), [["a", "x\r\ny", 'with "quotes"']]);
  assert.throws(() => readDelimited('a,"unfinished', ","), /closing quote/);
  const csv = "\uFEFFTerm;Definition;Subject\n" + Array.from({ length: 30_000 }, (_, i) => `"Name;${i}";"Definition\n${i}";tag::child`).join("\n");
  const table = parseCardTable(csv);
  assert.equal(table.header, true);
  const { plan, cards } = planCardTable(table, ["question", "answer", "tags"], table.header, "Spreadsheet.csv", "csv");
  assert.equal(plan.cards, 30_000);
  assert.equal(plan.modules.length, 15);
  assert.deepEqual(cards[0], { question: "Name;0", answer: "Definition\n0", tags: ["tag::child"] });
  assert.deepEqual(extractCards(docs(plan.modules[0])).slice(0, 2).map(card => card.front[0].text), ["Name;0", "Name;1"]);
  const quizlet = parseCardTable("SA node\tHeart's pacemaker\nAV node\tSlows conduction");
  assert.equal(planCardTable(quizlet, quizlet.mapping, quizlet.header, "", "quizlet").plan.cards, 2);
});

test("RemNote directions, clozes, hints and nested Markdown survive extraction", () => {
  const input = `# Biology

- **Heart**
  - F >> Answer
  - Prompt << Reverse
  - Two <> Ways
  - Concept :: Definition
  - Descriptor ;; Detail
  - The {{valve}}{({between chambers})} opens in {{diastole}}
  - Ignored >>>
    - Content stays
`;
  const { plan } = planRemNote(input, "Biology.md", "remnote");
  const doc = docs(plan.modules[0]);
  doc.check();
  const cards = extractCards(doc);
  assert.equal(plan.cards, 9);
  assert.deepEqual(cards.map(card => card.id), plan.modules[0].histories.map(history => history.cardId));
  assert.deepEqual(cards.slice(0, 7).map(card => [card.front[0].text, card.back[0].text]),
    [["F", "Answer"], ["Reverse", "Prompt"], ["Two", "Ways"], ["Ways", "Two"],
      ["Concept", "Definition"], ["Definition", "Concept"], ["Descriptor", "Detail"]]);
  assert.ok(cards.every(card => card.section[0] === "Biology"));
  assert.match(doc.textContent, /Hints: between chambers/);
  assert.match(doc.textContent, /Ignored >>>Content stays/);
  assert.equal(doc.child(1).child(0).child(1).type.name, "bulletList");
  assert.equal(plan.skippedCards, 1);
});

test("Memnoter CSV restores guarded formulas, controls and literal apostrophes", () => {
  const header = "question,answer,module,section,tags,state,due,interval,memnoter escaped fields v1";
  const exported = header + "\r\n'=1+1,-5,M,,tag,new,,0,1\r\n" +
    "\"'\r=4\",'\t@A1,M,,,new,,0,3\r\n'=literal,5,M,,,new,,0,0\r\n";
  const table = parseCardTable(exported, "Cards.csv");
  assert.deepEqual(table.rows.slice(1).map(row => row.slice(0, 2)), [
    ["=1+1", "-5"], ["\r=4", "\t@A1"], ["'=literal", "5"],
  ]);
  const { cards } = planCardTable(table, table.mapping, table.header, "Cards.csv", "csv");
  assert.deepEqual(cards.map(({question, answer}) => [question, answer]), [
    ["=1+1", "-5"], ["\r=4", "\t@A1"], ["'=literal", "5"],
  ]);
  assert.equal(parseCardTable("question,answer\r\n'=1+1,5").rows[1][0], "'=1+1");
});
