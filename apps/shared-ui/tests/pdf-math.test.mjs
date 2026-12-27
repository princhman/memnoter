import test from 'node:test';
import assert from 'node:assert/strict';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildPageLayoutFromTextContent } from 'textglide';
import { findPdfFormulas, mathMarkdown, readPdfMathInk, readSelectedMath } from '../src/lib/pdf-math.ts';
import { mathPdfBytes } from './browser/pdf-text-selection-pdf.mjs';

async function read(marks, end) {
  const pdf = await getDocument({ data: new Uint8Array(mathPdfBytes(marks)), verbosity: 0 }).promise;
  try {
    const page = await pdf.getPage(1), content = await page.getTextContent();
    const layout = buildPageLayoutFromTextContent(1, content, page.getViewport({ scale: 1 }));
    const formulas = findPdfFormulas(layout, await readPdfMathInk(page, content.items, OPS));
    const last = end ? layout.runs.findIndex(run => run.text.includes(end)) : layout.runs.length - 1;
    const paragraphs = readSelectedMath(layout, formulas, { start: { runIndex: 0, offset: 0 }, end: { runIndex: last, offset: layout.runs[last].text.length } }, () => true);
    return paragraphs && mathMarkdown(paragraphs);
  } finally { await pdf.destroy(); }
}
const prose = ['F1', 10, 40, 340, 'A full line of ordinary words stands above every formula here'];

for (const [name, marks, expected] of [
  ['a root under a fraction bar keeps to its own part', [
    ['CMMI10', 10, 120, 300, 'x'], ['CMR10', 10, 129, 300, '='], ['CMMI10', 10, 147, 307, 'a'], [140, 162, 302.5],
    ['CMSY10', 10, 141, 299, '\x01'], [149.3, 156, 299], ['CMMI10', 10, 150, 291, 'b'],
  ], 'x=\\frac{a}{\\sqrt{b}}'],
  ['limits belong to their sum, not to the letter after it', [
    ['CMMI10', 10, 120, 300, 'x'], ['CMR10', 10, 129, 300, '='], ['CMEX10', 10, 142, 309.4, '\x00'], ['CMMI7', 7, 143, 313, 'n'],
    ['CMMI7', 7, 138, 288, 'i'], ['CMR7', 7, 141.5, 288, '=1'], ['CMMI10', 10, 154, 300, 'a'], ['CMMI7', 7, 159, 298.5, 'i'],
  ], 'x=\\sum_{i=1}^{n}a_{i}'],
  // Notes would read b_m\} as one long subscript.
  ['scripts are braced', [
    ['CMMI10', 10, 120, 300, 'x'], ['CMR10', 10, 129, 300, '='], ['CMR10', 10, 138, 300, '('], ['CMMI10', 10, 143, 300, 'b'], ['CMMI7', 7, 148, 298.5, 'm'], ['CMR10', 10, 152, 300, ')'],
  ], 'x=(b_{m})'],
  // pdf.js reports this glyph as an apostrophe.
  ['a glyph without a Unicode name is read from its font', [
    ['CMMI10', 10, 120, 300, 'x'], ['CMSY10', 10, 129, 300, "'"], ['CMMI10', 10, 138, 300, 'y'],
  ], 'x\\simeq y'],
]) test(`PDF formulas: ${name}`, async () => {
  assert.equal(await read([prose, ...marks]), `${prose[4]}\n\n$$\n${expected}\n$$`);
});

test('PDF formulas: one that cannot be read whole stays plain text', async () => {
  // No font table names this glyph, so writing the rest would silently change the formula.
  const unknown = [prose, ['CMMI10', 10, 120, 300, 'x'], ['CMSY10', 10, 129, 300, '6'], ['CMSY10', 10, 135, 300, '7'], ['CMMI10', 10, 144, 300, 'y']];
  assert.equal(await read(unknown), null);
});

test('PDF formulas: selecting only a numerator does not invent the rest of the fraction', async () => {
  const fraction = [prose, ['CMMI10', 10, 147, 307, 'a'], [140, 162, 302.5], ['CMMI10', 10, 149, 291, 'b'], ['CMR10', 10, 165, 300, '='], ['CMMI10', 10, 175, 300, 'c']];
  const text = await read(fraction, 'a');
  assert.ok(!text?.includes('frac') && !text?.includes('b'), String(text));
});
