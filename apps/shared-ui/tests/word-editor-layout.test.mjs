import test from 'node:test';
import assert from 'node:assert/strict';
import { schema } from '@stll/folio-core/prosemirror/schema';
import { toFlowBlocks } from '@stll/folio-core/layout-bridge/convert/toFlowBlocks';
import { layoutDocument } from '@stll/folio-core/layout-engine';
import { resolveEffectiveParagraphSpacingTree } from '@stll/folio-core/layout-engine/paragraphSpacing';
import { tryBuildIncrementalMeasures } from '@stll/folio-core/paged-layout/incrementalMeasure';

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
function remeasure(before, after, index, width = 200) {
  const pos = after.blocks[index].pmStart + 1;
  return tryBuildIncrementalMeasures({
    previousBlocks: resolveEffectiveParagraphSpacingTree(before.blocks),
    previousMeasures: before.measures,
    previousBlockWidths: before.blocks.map(() => 200),
    nextBlocks: resolveEffectiveParagraphSpacingTree(after.blocks),
    nextBlockWidths: after.blocks.map(() => width),
    dirtyRange: { from: pos, to: pos },
    measureBlock: (_block, _width, changed) => after.measures[changed],
  });
}
test('unchanged line advances retain full-layout pagination after repeated edits before and across pages', () => {
  const texts = Array.from({ length: 19 }, (_, index) => `Paragraph ${index} has a pair of measured lines.`);
  let before = artifacts(texts), layout = layoutDocument(before.blocks, before.measures, options);
  for (const [index, inserted] of [[0, 'xxx'], [9, 'x'], [18, 'xx'], [0, 'y'], [9, 'yyy'], [18, 'z']]) {
    const old = JSON.stringify(layout);
    texts[index] = inserted + texts[index];
    const after = artifacts(texts), full = layoutDocument(after.blocks, after.measures, options);
    const result = remeasure(before, after, index);
    assert.deepEqual(result.measuredBlockIndexes, [index]);
    assert.ok(result.measures.every((measure, i) => measure === (i === index ? after : before).measures[i]));
    const next = layoutDocument(after.blocks, result.measures, options);
    assert.deepEqual(JSON.parse(JSON.stringify(next)), JSON.parse(JSON.stringify(full)), 'every page, fragment and position equals a fresh full layout');
    assert.equal(JSON.stringify(layout), old, 'translation never mutates the previously published layout');
    before = after; layout = next;
  }
});
test('layout refreshes dirty line metrics and refuses stale column widths', () => {
  const texts = ['First paragraph', 'Second paragraph', 'Third paragraph'];
  const before = artifacts(texts);
  for (const change of ['line count', 'line height', 'cached break', 'paragraph format']) {
    const after = artifacts(['Inserted ' + texts[0], ...texts.slice(1)]);
    if (change === 'line count') after.measures[0].lines.pop();
    if (change === 'line height') after.measures[0].lines[0].lineHeight++;
    if (change === 'cached break') after.measures[0].lines[0].renderedPageBreakBefore = true;
    if (change === 'paragraph format') after.blocks[0].attrs.alignment = 'center';
    const result = remeasure(before, after, 0);
    assert.deepEqual(result.measuredBlockIndexes, [0], change);
    assert.equal(result.measures[0], after.measures[0], change);
    assert.deepEqual(layoutDocument(after.blocks, result.measures, options), layoutDocument(after.blocks, after.measures, options), change);
    assert.equal(remeasure(before, after, 0, 180), null, 'a changed width invalidates all prior measurements');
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
    assert.equal(remeasure(before, after, 1), null, 'table rows require full measurement');
    const fragments = pages => pages.flatMap(page => page.fragments);
    const previous = fragments(layout.pages);
    const current = fragments(full.pages);
    const delta = after.doc.content.size - before.doc.content.size;
    assert.equal(current.at(-1).pmStart, previous.at(-1).pmStart + delta);
    assert.equal(current.at(-1).pmEnd, previous.at(-1).pmEnd + delta);
    assert.equal(current[0].pmStart, previous[0].pmStart);
    const splits = pages => pages.map(page => page.fragments.filter(f => f.kind === 'table').map(f => [f.fromRow, f.toRow, f.y, f.height]));
    assert.ok(splits(layout.pages).filter(page => page.length).length >= 2);
    assert.deepEqual(splits(full.pages), splits(layout.pages));
    before = after; layout = full;
  }
  const taller = make('Changed row height'); taller.measures[1].rows[0].height++;
  assert.equal(remeasure(before, taller, 1), null, 'a changed row height requires full pagination');
});
