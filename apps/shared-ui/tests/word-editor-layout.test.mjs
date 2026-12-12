import test from 'node:test';
import assert from 'node:assert/strict';
import { schema } from '@stll/folio-core/prosemirror/schema';
import { toFlowBlocks } from '@stll/folio-core/layout-bridge/convert/toFlowBlocks';
import { layoutDocument } from '@stll/folio-core/layout-engine';
import { reusePagination } from '@stll/folio-core/paged-layout/reusePagination';

// Independent full pagination is the oracle, including split paragraph positions.
const options = { pageSize: { w: 240, h: 120 }, margins: { left: 20, right: 20, top: 20, bottom: 20 } };
function artifacts(texts) {
  const doc = schema.node('doc', null, texts.map(text => schema.node('paragraph', null, [schema.text(text)])));
  let pos = 0;
  const blocks = texts.map((text, index) => {
    const block = { kind: 'paragraph', id: `p${index}`, pmStart: pos, pmEnd: pos + text.length + 2,
      attrs: { widowControl: false }, runs: [{ kind: 'text', text, pmStart: pos + 1, pmEnd: pos + 1 + text.length }] };
    pos += text.length + 2;
    return block;
  });
  const measures = texts.map(text => {
    const middle = Math.floor(text.length / 2);
    return { kind: 'paragraph', totalHeight: 40, lines: [
      { fromRun: 0, toRun: 0, fromChar: 0, toChar: middle, width: 100, ascent: 15, descent: 5, lineHeight: 20 },
      { fromRun: 0, toRun: 0, fromChar: middle, toChar: text.length, width: 100, ascent: 15, descent: 5, lineHeight: 20 },
    ] };
  });
  return { doc, blocks, measures };
}
function reuse(before, after, index, layout) {
  return reusePagination({ layout, beforeDoc: before.doc, doc: after.doc, previousBlocks: before.blocks,
    previousMeasures: before.measures, blocks: after.blocks, measures: after.measures, measuredBlockIndexes: [index] });
}
test('unchanged line advances retain full-layout pagination after repeated edits before and across pages', () => {
  const texts = Array.from({ length: 19 }, (_, index) => `Paragraph ${index} has a pair of measured lines.`);
  let before = artifacts(texts), layout = layoutDocument(before.blocks, before.measures, options);
  for (const [index, inserted] of [[0, 'xxx'], [9, 'x'], [18, 'xx'], [0, 'y'], [9, 'yyy'], [18, 'z']]) {
    const old = JSON.stringify(layout);
    texts[index] = inserted + texts[index];
    const after = artifacts(texts), full = layoutDocument(after.blocks, after.measures, options);
    const next = reuse(before, after, index, layout);
    assert.ok(next, 'a text edit with unchanged measured advances reuses pagination');
    assert.deepEqual(JSON.parse(JSON.stringify(next)), JSON.parse(JSON.stringify(full)), 'every page, fragment and position equals a fresh full layout');
    assert.equal(JSON.stringify(layout), old, 'translation never mutates the previously published layout');
    before = after; layout = next;
  }
});
test('pagination reuse refuses wrap, line-metric and paragraph-format changes', () => {
  const texts = ['First paragraph', 'Second paragraph', 'Third paragraph'];
  const before = artifacts(texts), layout = layoutDocument(before.blocks, before.measures, options);
  for (const change of ['line count', 'line height', 'cached break', 'paragraph format']) {
    const after = artifacts(['Inserted ' + texts[0], ...texts.slice(1)]);
    if (change === 'line count') after.measures[0].lines.pop();
    if (change === 'line height') after.measures[0].lines[0].lineHeight++;
    if (change === 'cached break') after.measures[0].lines[0].renderedPageBreakBefore = true;
    if (change === 'paragraph format') after.doc = schema.node('doc', null, [schema.node('paragraph', { alignment: 'center' }, [schema.text('Inserted ' + texts[0])]), ...after.doc.content.content.slice(1)]);
    assert.equal(reuse(before, after, 0, layout), null, change);
  }
});


test('table text edits retain full-layout row splits and shifted document positions', () => {
  const p = text => schema.node('paragraph', null, [schema.text(text)]);
  const cell = text => schema.node('tableCell', null, [p(text)]);
  const make = text => {
    const doc = schema.node('doc', null, [p('Before'), schema.node('table', null, [
      schema.node('tableRow', null, [cell(text), cell('Right first row')]),
      schema.node('tableRow', null, [cell('Left second row'), cell('Right second row')]),
    ]), p('After')]);
    const blocks = toFlowBlocks(doc);
    const paragraph = text => artifacts([text]).measures[0];
    const measures = blocks.map(block => block.kind === 'paragraph' ? paragraph(block.runs[0].text) : {
      kind: 'table', totalWidth: 200, totalHeight: 80, columnWidths: [100, 100],
      rows: block.rows.map(row => ({ height: 40, cells: row.cells.map(cell => ({ width: 100, height: 40,
        colSpan: 1, rowSpan: 1, blocks: cell.blocks.map(block => paragraph(block.runs[0].text)) })) })),
    });
    return { doc, blocks, measures };
  };
  let before = make('Left first row'), layout = layoutDocument(before.blocks, before.measures, options);
  for (const text of ['Inserted left first row', 'Short', 'Another edit to the first row']) {
    const after = make(text), full = layoutDocument(after.blocks, after.measures, options);
    const next = reuse(before, after, 1, layout);
    assert.ok(next);
    assert.deepEqual(JSON.parse(JSON.stringify(next)), JSON.parse(JSON.stringify(full)));
    before = after; layout = next;
  }
  const taller = make('Changed row height'); taller.measures[1].rows[0].height++;
  assert.equal(reuse(before, taller, 1, layout), null, 'a changed row height requires full pagination');
});
