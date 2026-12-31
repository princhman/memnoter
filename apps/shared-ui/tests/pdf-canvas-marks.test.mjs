import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { createPdfCanvasMark, readPdfCanvasMarks, removePdfCanvasMark, updatePdfTextBox, simplifyInk } from '../src/lib/pdf-canvas-marks.ts';
import { createPdfAnnotation, readPdfAnnotations } from '../src/lib/pdf-annotations.ts';
const stroke = { kind: 'ink', page: 1, color: '#9333ea', width: 0.004, points: [{ x: 0.9, y: 0.2 }, { x: 1.3, y: 0.4 }] };
function copy(doc) { const next = new Y.Doc(); Y.applyUpdate(next, Y.encodeStateAsUpdate(doc)); return next; }
test('older highlight-only load/edit/save preserves unknown ink and text roots', () => {
  const doc = new Y.Doc();
  createPdfCanvasMark(doc, stroke);
  const id = createPdfCanvasMark(doc, { kind: 'text', page: 1, color: '#9333ea', x: -0.4, y: 0.4, body: '<b>plain</b>' });
  updatePdfTextBox(doc, id, { x: 1.2, body: 'Beside the page' });
  const expected = readPdfCanvasMarks(doc);
  const old = copy(doc);
  assert.deepEqual(readPdfAnnotations(old), []);
  createPdfAnnotation(old, { kind: 'highlight', anchors: [{ page: 1, regions: [{ x: 0, y: 0, width: 0.1, height: 0.1 }] }] });
  assert.deepEqual(readPdfCanvasMarks(copy(old)), expected);
});
test('concurrent strokes merge and tombstones beat delayed delivery', () => {
  const a = new Y.Doc(); const b = new Y.Doc();
  const id = createPdfCanvasMark(a, stroke);
  createPdfCanvasMark(b, { ...stroke, page: 2 });
  const delayed = Y.encodeStateAsUpdate(a);
  removePdfCanvasMark(a, id);
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, delayed);
  assert.equal(readPdfCanvasMarks(b).length, 2);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  assert.deepEqual(readPdfCanvasMarks(copy(b)), readPdfCanvasMarks(a));
  assert.equal(readPdfCanvasMarks(b).length, 1);
});
test('ink reduction retains cross-edge endpoints and rejects malformed marks', () => {
  const points = Array.from({ length: 100000 }, (_, i) => ({ x: i / 50000, y: 0.2 }));
  const reduced = simplifyInk(points);
  assert.deepEqual(reduced[0], points[0]); assert.deepEqual(reduced.at(-1), points.at(-1));
  assert.ok(reduced.length < 3000);
  const doc = new Y.Doc();
  assert.throws(() => createPdfCanvasMark(doc, { ...stroke, points: [{ x: NaN, y: 0 }] }));
  assert.deepEqual(readPdfCanvasMarks(doc), []);
});
test('a heavily drawn PDF stays within the existing 32 MiB library budget', t => {
  const doc = new Y.Doc();
  const points = Array.from({ length: 100 }, (_, i) => ({ x: i / 60, y: 0.4 + Math.sin(i) / 10 }));
  for (let i = 0; i < 2000; i++) createPdfCanvasMark(doc, { ...stroke, points });
  const bytes = Y.encodeStateAsUpdate(doc).byteLength;
  t.diagnostic(`2000 strokes, 100 points each: ${bytes} encoded bytes`);
  assert.ok(bytes < 8 * 1024 * 1024, `2000 strokes encoded to ${bytes} bytes`);
  assert.equal(readPdfCanvasMarks(copy(doc)).length, 2000);
});
test('a resized text box keeps its width; an untouched or reset one has none', () => {
  const doc = new Y.Doc();
  const id = createPdfCanvasMark(doc, { kind: 'text', page: 1, color: '#9333ea', x: 0.1, y: 0.2, body: 'Wrap me' });
  assert.equal('width' in readPdfCanvasMarks(doc)[0], false);
  updatePdfTextBox(doc, id, { width: 0.5 });
  updatePdfTextBox(doc, id, { body: 'Edited later' });
  assert.equal(readPdfCanvasMarks(copy(doc))[0].width, 0.5);
  assert.throws(() => updatePdfTextBox(doc, id, { width: 0 }));
  updatePdfTextBox(doc, id, { width: null });
  assert.equal('width' in readPdfCanvasMarks(copy(doc))[0], false);
});
