import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tableActionPlacement } from '../src/lib/table-viewport.ts';

test('tall tables keep the actions and Add row inside the visible pane', () => {
  for (const bottom of [260, 720]) {
    const { rowTop, toolbarTop, above } = tableActionPlacement(40, bottom, bottom);
    const editing = tableActionPlacement(40, bottom, bottom, bottom - 32);
    assert.ok(!editing.above && editing.toolbarTop + 80 < bottom - 32);
    assert.ok(rowTop + 18 <= bottom);
    assert.ok(above && toolbarTop <= rowTop && toolbarTop >= 80);
  }
  assert.deepEqual(tableActionPlacement(40, 190, 720), { rowTop: 196, toolbarTop: 216, above: false });
  assert.deepEqual(tableActionPlacement(120, 240, 720), { rowTop: 246, toolbarTop: 114, above: true });
});
