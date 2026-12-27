import assert from 'node:assert/strict';
import test from 'node:test';
import { detectQuestionLabels } from '../src/lib/question-detect.ts';
import { draftQuestions } from '../src/lib/question-detect-draft.ts';
import { pageWords } from '../src/lib/question-detect-words.ts';
import { answerSpace, clearCut, contentSpans, Ink, invisibleFonts, pageGraphics } from '../src/lib/question-detect-space.ts';

// A page from [x, y, text] lines; every word is 0.008 wide per character.
function page(...lines) {
  const words = lines.flatMap(([x, y, text]) => {
    let at = x;
    return text.split(' ').map(part => {
      const word = [at, y, at + part.length * 0.008, y + 0.014, part];
      at = word[2] + 0.008;
      return word;
    });
  });
  return { words, bold: [] };
}
const filler = 'Explain your reasoning carefully and state every assumption.';
const paths = pages => detectQuestionLabels(pages).map(p => p.parts.map(part => part.path));
const tree = nodes => nodes.map(node => node.children.length ? [node.label, tree(node.children)] : node.label);
const draft = pages => draftQuestions(detectQuestionLabels(pages));

test('reads the common label styles', () => {
  const numbered = labels => paths([page(...labels.flatMap((label, i) => [[0.08, 0.1 + i * 0.2, `${label} ${filler}`]]))])[0];
  assert.deepEqual(numbered(['1', '2', '3']), ['1', '2', '3']);
  assert.deepEqual(numbered(['1.', '2.', '3.']), ['1', '2', '3']);
  assert.deepEqual(numbered(['Q1.', 'Q2.', 'Q3.']), ['1', '2', '3']);
  assert.deepEqual(numbered(['0 1', '0 2', '0 3']), ['1', '2', '3']);
  assert.deepEqual(numbered(['0 7 . 1', '0 7 . 2', '0 8 . 1']), ['7.1', '7.2', '8.1']);
  assert.deepEqual(numbered(['A1.', 'A2.', 'B1.', 'B2.']), ['a.1', 'a.2', 'b.1', 'b.2']);
  assert.deepEqual(numbered(['Exercise 1', 'Exercise 2', 'Exercise 3']), ['1', '2', '3']);
  assert.deepEqual(numbered(['7.1', '7.2', '8.1']), ['7.1', '7.2', '8.1']);
  assert.deepEqual(draft([page([0.08, 0.1, `A1. ${filler}`], [0.08, 0.4, `A2. ${filler}`])]).questions.map(q => q.label), ['A1', 'A2']);
});

test('nests lettered and roman parts', () => {
  const pages = [page(
    [0.08, 0.1, `1. ${filler}`],
    [0.12, 0.2, `(a) ${filler}`],
    [0.16, 0.3, `(i) ${filler}`],
    [0.16, 0.4, `(ii) ${filler}`],
    [0.12, 0.5, `(b) ${filler}`],
    [0.08, 0.6, `2. (a) ${filler}`],
  )];
  assert.deepEqual(paths(pages)[0], ['1', '1.a', '1.a.i', '1.a.ii', '1.b', '2', '2.a']);
  const { questions } = draft(pages);
  assert.deepEqual(tree(questions), [['1', [['a', ['i', 'ii']], 'b']], ['2', ['a']]]);
  // A question keeps its stem only, and none when its first part shares the row.
  const stem = questions[0].boxes[0].rect;
  assert.ok(stem.y < 0.1 && stem.y + stem.height <= 0.2);
  assert.deepEqual(questions[1].boxes, []);
  assert.equal(questions[1].children[0].boxes.length, 1);
});

test('a part running over pages gets a region on each, without running heads', () => {
  const head = [0.3, 0.06, 'Paper COMP0000 sample sitting'];
  const pages = [
    page(head, [0.08, 0.1, `1. ${filler}`], [0.12, 0.5, `(a) ${filler}`]),
    page(head, [0.12, 0.1, filler], [0.12, 0.2, filler], [0.08, 0.5, `2. ${filler}`]),
    page(head, [0.12, 0.1, 'Additional page, if required. Write the question numbers in the margin.'], [0.12, 0.2, filler]),
  ];
  const { questions } = draft(pages);
  const part = questions[0].children[0];
  assert.deepEqual(part.boxes.map(box => box.pageIndex), [0, 1]);
  assert.ok(part.boxes[1].rect.y > 0.074 && part.boxes[1].rect.y + part.boxes[1].rect.height <= 0.5);
  // Extra answer space after the last question belongs to none.
  assert.deepEqual(questions[1].boxes.map(box => box.pageIndex), [1]);
});

test('a copyright line at the foot of the page stays out of the crop', () => {
  const { questions } = draft([page([0.08, 0.1, `1. ${filler}`], [0.12, 0.5, filler], [0.08, 0.9, '© Examining Board 2022'])]);
  const { y, height } = questions[0].boxes[0].rect;
  assert.ok(y + height <= 0.9);
});

test('two columns read left then right', () => {
  const lines = [];
  for (let i = 0; i < 3; i++) {
    lines.push([0.07, 0.1 + i * 0.27, `${i + 1}. Find the value of x`], [0.53, 0.1 + i * 0.27, `${i + 4}. Find the value of y`]);
    for (let j = 1; j < 7; j++) lines.push([0.09, 0.1 + i * 0.27 + j * 0.03, 'and explain the answer'], [0.55, 0.1 + i * 0.27 + j * 0.03, 'and explain the answer']);
  }
  const pages = [page(...lines)];
  assert.deepEqual(paths(pages)[0], ['1', '2', '3', '4', '5', '6']);
  const [first, , , fourth] = draft(pages).questions;
  assert.ok(first.boxes[0].rect.x + first.boxes[0].rect.width < 0.53);
  assert.ok(fourth.boxes[0].rect.x > 0.45);
});

test('skips cover pages and pages without text', () => {
  const pages = [
    page([0.1, 0.1, 'Instructions to candidates'], [0.1, 0.2, '1. Write your name in the box.'], [0.1, 0.3, '2. Answer all questions in black ink.']),
    { words: [], bold: [] },
    page([0.08, 0.1, `1. ${filler}`], [0.08, 0.4, `2. ${filler}`]),
  ];
  assert.deepEqual(paths(pages), [[], [], ['1', '2']]);
  assert.equal(draft(pages).skipped, 1);
});

test('numbered proof lines and answer options are not questions', () => {
  const pages = [page(
    [0.08, 0.1, `1. ${filler}`],
    [0.12, 0.15, '(a) Show that the argument is valid. [4 marks]'],
    [0.18, 0.2, '1) P implies Q (premise)'],
    [0.18, 0.25, '2) P (assumption)'],
    [0.18, 0.3, '3) Q (MP 1, 2)'],
    [0.12, 0.35, '(b) Which of these is true? [1 marks]'],
    [0.18, 0.4, 'A the first one'],
    [0.18, 0.45, 'B the second one'],
    [0.08, 0.6, `2. ${filler} [3 marks]`],
  )];
  assert.deepEqual(paths(pages)[0], ['1', '1.a', '1.b', '2']);
});

test('splits pdf.js items into words and joins touching pieces', () => {
  const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
  const item = (str, x, width, fontName = 'f') => ({ str, transform: [10, 0, 0, 10, x, 400], width, fontName });
  const { words, bold } = pageWords([item('Ques', 10, 20, 'b'), item('tion 1', 30, 28)], viewport, name => name === 'b');
  assert.deepEqual(words.map(word => word[4]), ['Question', '1']);
  assert.equal(bold.length, 1);
  assert.ok(Math.abs(words[0][1] - 0.49) < 1e-9);
});

const ops = Object.fromEntries(['save', 'restore', 'transform', 'paintFormXObjectBegin', 'paintFormXObjectEnd', 'constructPath', 'endPath', 'setFillRGBColor', 'setStrokeRGBColor', 'setFont', 'showText', 'setTextRenderingMode', 'setLineCap', 'setLineJoin', 'setGState', 'stroke', 'closeStroke', 'fill', 'eoFill', 'paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintSolidColorImageMask'].map((name, i) => [name, i + 1]));
const viewport = { width: 1000, height: 1000, transform: [1, 0, 0, 1, 0, 0] };
const rule = (x0, y, x1) => [ops.constructPath, [ops.stroke, [[0, x0, y, 1, x1, y]]]];
const rectangle = (x0, y0, x1, y1) => [ops.constructPath, [ops.stroke, [[0, x0, y0, 1, x1, y0, 1, x1, y1, 1, x0, y1, 4]]]];

test('treats dotted and ruled lines and empty boxes as answer space, not tables', () => {
  const { words } = page(
    [0.1, 0.1, 'State what the register holds.'],
    [0.1, 0.2, '.................................................. [2]'],
    [0.1, 0.3, 'Answer'],
    [0.2, 0.62, 'Register Value'],
  );
  const drawn = [rule(200, 314, 800), rectangle(100, 400, 900, 550), rectangle(100, 600, 900, 660), rule(100, 630, 900)];
  const graphics = pageGraphics(drawn.map(d => d[0]), drawn.map(d => d[1]), ops, viewport);
  const top = box => Math.round(box[1] * 100) / 100;
  // The dotted line, the ruled line, the empty box and the "Answer" beside its line. The table stays.
  assert.deepEqual([...new Set(answerSpace(words, graphics).hidden.map(top))].sort(), [0.2, 0.3, 0.31, 0.4]);
});

test('ends a crop at the last content and splits it around answer space', () => {
  const rows = new Uint8Array(1000);
  const paint = (from, to, ink) => rows.fill(ink, from, to);
  paint(10, 100, Ink.Content);
  paint(110, 125, Ink.Weak); // marks right under the question
  paint(150, 300, Ink.Answer);
  paint(320, 400, Ink.Content);
  paint(450, 700, Ink.Answer);
  paint(720, 735, Ink.Weak); // marks on an answer line
  assert.deepEqual(contentSpans(rows, 1000), [[10, 125], [320, 400]]);
});

const curve = (x, y) => [ops.constructPath, [ops.stroke, [[0, x, y, 2, x + 5, y - 8, x + 12, y - 8, x + 16, y]]]];

test('treats pen strokes on answer lines as answer space, not diagrams or ink beside the question', () => {
  const { words } = page(
    [0.1, 0.1, 'Draw the state machine and count the ways.'],
  );
  const drawn = [
    curve(320, 552), // a printed graph on the lines, drawn with the default caps
    rule(70, 500, 930), rule(70, 530, 930), rule(70, 570, 930),
    [ops.setLineCap, [1]], [ops.setLineJoin, [1]],
    curve(700, 111), // circled beside the question
    curve(300, 250), // a printed diagram, away from any line
    curve(200, 566), curve(230, 566), curve(400, 525),
  ];
  const graphics = pageGraphics(drawn.map(d => d[0]), drawn.map(d => d[1]), ops, viewport);
  const space = answerSpace(words, graphics);
  const strokes = space.hidden.filter(box => box[3] - box[1] > 0.002).map(box => Math.round(box[0] * 100) / 100);
  assert.deepEqual(strokes.sort(), [0.2, 0.23, 0.4]);
  assert.equal(space.hidden.length, 6);
});

test('finds the fonts a scanner layer paints invisibly', () => {
  const shown = [[ops.setFont, ['printed']], [ops.showText, []], [ops.setTextRenderingMode, [3]], [ops.setFont, ['scanned']], [ops.showText, []]];
  assert.deepEqual([...invisibleFonts(shown.map(d => d[0]), shown.map(d => d[1]), ops)], ['scanned']);
});

test('parts set out in two columns get a crop each, listed in their own order', () => {
  const { questions } = draft([page(
    [0.08, 0.1, `B8. ${filler}`],
    [0.12, 0.2, '(i) p implies p'], [0.55, 0.2, '(iv) p and q implies p'],
    [0.12, 0.26, '(ii) p implies q'], [0.55, 0.26, '(v) p or p implies p'],
    [0.12, 0.32, '(iii) p and q implies q and p'],
    [0.08, 0.5, `B9. ${filler}`],
  )]);
  const [b8] = questions;
  assert.deepEqual(tree([b8]), [['B8', ['i', 'ii', 'iii', 'iv', 'v']]]);
  const part = label => b8.children.find(node => node.label === label).boxes[0].rect;
  assert.ok(part('i').x + part('i').width < 0.55, '(i) stops before the second column');
  assert.ok(part('iv').x > 0.5 && part('iv').x < 0.55, '(iv) starts at its own label');
  assert.ok(part('iii').x + part('iii').width > 0.55, 'a part alone on its row keeps the full width');
});

test('a part named in running text is not a part of its own', () => {
  const { questions } = draft([page(
    [0.08, 0.1, `A2. ${filler}`],
    [0.12, 0.2, '(i) Show the theorem by the deduction recipe.'],
    [0.12, 0.26, '(ii) The statement point (v) of (a) is the type of the script.'],
    [0.08, 0.5, `A3. ${filler}`],
  )]);
  assert.deepEqual(tree([questions[0]]), [['A2', ['i', 'ii']]]);
  const ii = questions[0].children[1].boxes[0].rect;
  assert.ok(ii.x < 0.12 && ii.x + ii.width > 0.6, '(ii) keeps its whole row');
});

test('closely set parts are cut between their lines, not through them', () => {
  const lines = ['(i) f x y := y x', '(ii) g x y := x z', '(iii) h x x := x'];
  // 0.014 of text every 0.016 of the page, as in a list with no extra spacing.
  const { questions } = draft([page([0.08, 0.1, `1. ${filler}`], ...lines.map((text, i) => [0.12, 0.2 + i * 0.016, text]), [0.08, 0.5, `2. ${filler}`])]);
  questions[0].children.forEach((part, i) => {
    const { y, height } = part.boxes[0].rect, text = 0.2 + i * 0.016;
    assert.ok(y <= text && y + height >= text + 0.014, `(${part.label}) holds its whole line`);
    if (i) assert.ok(y >= text - 0.002, `(${part.label}) leaves out the line above`);
    if (i < 2) assert.ok(y + height <= text + 0.016, `(${part.label}) leaves out the line below`);
  });
});

test('a cut that lands on letters moves to the nearest blank row', () => {
  const cut = (rows, at) => clearCut(row => rows[row] === '#', at, 3);
  assert.equal(cut('###..###', 4), 4);
  assert.equal(cut('###..###', 2), 4);
  assert.equal(cut('###..###', 6), 4);
  assert.equal(cut('########', 4), 4);
});
