import test from 'node:test';
import assert from 'node:assert/strict';
import { documentName, parsePage, parsePdfView, parsePdfPane, visiblePages } from '../src/lib/pdf-state.ts';
test('PDF names drop only their final PDF extension', () => {
  assert.equal(documentName('Lecture.PDF'), 'Lecture');
  assert.equal(documentName('a.pdf.notes.pdf'), 'a.pdf.notes');
  assert.equal(documentName('notes'), 'notes');
});
test('page entry rejects partial, fractional and out of range values', () => {
  for (const value of ['', '0', '49', '1.2', '2abc', '-1', 'Infinity']) assert.equal(parsePage(value, 48), null);
  assert.equal(parsePage(' 12 ', 48), 12);
  assert.equal(parsePage('48', 48), 48);
});
test('render window includes visible mixed-size pages and one neighbour', () => {
  assert.deepEqual(visiblePages([100, 200, 100, 300, 100], 110, 100), [0, 1, 2]);
  assert.deepEqual(visiblePages([100, 200, 100, 300, 100], 350, 200), [1, 2, 3, 4]);
  assert.deepEqual(visiblePages([], 0, 100), []);
  assert.deepEqual(visiblePages([100, 100, 100], 0, 50), [0, 1]);
});
test('persisted view tolerates corrupt state and clamps zoom', () => {
  assert.deepEqual(parsePdfView(null), { page: 1, zoom: 1 });
  assert.deepEqual(parsePdfView({ page: -1, zoom: Infinity }), { page: 1, zoom: 1 });
  assert.deepEqual(parsePdfView({ page: 12, zoom: 1.5 }), { page: 12, zoom: 1.5 });
  assert.deepEqual(parsePdfView({ page: 3.2, zoom: 10 }), { page: 1, zoom: 3 });
  assert.deepEqual(parsePdfView({ page: 2, zoom: 1.2, horizontal: 743 }), { page: 2, zoom: 1.2, horizontal: 743 });
  assert.deepEqual(parsePdfView({ horizontal: -20 }), { page: 1, zoom: 1 });
});

test('pane state restores each field independently and bounds its width', () => {
  assert.deepEqual(parsePdfPane(null), { open: false, width: 420, active: null });
  const state = { open: true, width: 480, active: 'lecture-3' };
  assert.deepEqual(parsePdfPane(JSON.parse(JSON.stringify(state))), state);
  assert.deepEqual(parsePdfPane({ open: 1, width: -20, active: 3 }), { open: false, width: 320, active: null });
  assert.equal(parsePdfPane({ width: Infinity }).width, 420);
});

test('pending PDF quotes are isolated by destination module, including late completion', async () => {
  const { pdfQuoteStore } = await import('../src/lib/pending-pdf-quote.ts');
  const a = pdfQuoteStore('a'), b = pdfQuoteStore('b');
  a.setState(() => ({ moduleId: 'a', kind: 'text', status: 'draft', id: 'a1', parts: [] }));
  assert.equal(b.state, null);
  b.setState(() => ({ moduleId: 'b', kind: 'text', status: 'draft', id: 'b1', parts: [] }));
  assert.equal(pdfQuoteStore('a').state.id, 'a1');
  a.setState(() => null);
  assert.equal(pdfQuoteStore('b').state.id, 'b1');
  b.setState(() => null);
});

test('PDF search preserves page numbers and readable results around failures, and can retry', async () => {
  const { readPdfSearchText } = await import('../src/lib/pdf-page-requests.ts');
  let fail = true;
  const pdf = { numPages: 4, async getPage(page) {
    if (fail && page === 2) throw new Error('Page unavailable');
    return { async getTextContent() {
      if (fail && page === 3) throw new Error('Text unavailable');
      return { items: [{ str: String(page), hasEOL: true }] };
    } };
  } };
  assert.deepEqual(await readPdfSearchText(pdf, () => false), { texts: ['1\n', '', '', '4\n'], failed: 2 });
  fail = false;
  assert.deepEqual(await readPdfSearchText(pdf, () => false), { texts: ['1\n', '2\n', '3\n', '4\n'], failed: 0 });
  assert.equal(await readPdfSearchText(pdf, () => true), null);
});
