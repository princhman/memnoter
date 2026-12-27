import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acknowledgeDraft, openDraft, withDrawingLock } from '../src/lib/portable-draft.ts';

const owner = { moduleId: 'module', imageId: 'drawing' };
function storage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: index => [...data.keys()][index] ?? null,
    getItem: name => data.get(name) ?? null,
    setItem: (name, value) => data.set(name, value),
    removeItem: name => data.delete(name),
  };
}

test('an old drawing acknowledgement cannot remove another window’s retained edits', async () => {
  const files = storage();
  const first = openDraft(owner, files);
  assert.ok(first.checkpoint({ strokes: [1] }, null));
  const next = openDraft(owner, files);
  assert.ok(next.checkpoint({ strokes: [1, 2] }, null));
  await acknowledgeDraft(owner, first.receipt(), files);
  first.discard();
  assert.deepEqual(JSON.parse(openDraft(owner, files).retained).document.strokes, [1, 2]);
  await acknowledgeDraft(owner, next.receipt(), files);
  assert.equal(openDraft(owner, files).retained, null);
});

test('two windows cannot edit the same portable drawing concurrently', async t => {
  const held = new Set();
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    async request(name, options, run) {
      assert.equal(options.ifAvailable, true);
      if (held.has(name)) return run(null);
      held.add(name);
      try { return await run({ name }); } finally { held.delete(name); }
    },
  } });
  t.after(() => { if (original) Object.defineProperty(navigator, 'locks', original); else delete navigator.locks; });
  await withDrawingLock(owner, async () => {
    await assert.rejects(withDrawingLock(owner, async () => assert.fail('competing edit')), /another window/);
    await withDrawingLock({ ...owner, imageId: 'other' }, async () => {});
  });
  await withDrawingLock(owner, async () => {});
});

test('without Web Locks a stale editor cannot overwrite a new checkpoint', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  t.after(() => { if (original) Object.defineProperty(navigator, 'locks', original); else delete navigator.locks; });
  const files = storage();
  const a = openDraft(owner, files);
  const b = openDraft(owner, files);
  assert.ok(a.checkpoint({ strokes: [1] }, null));
  assert.ok(b.checkpoint({ strokes: [2] }, null));
  assert.equal(files.length, 2);
  const previous = a.receipt();
  assert.ok(a.checkpoint({ strokes: [1, 3] }, null));
  await acknowledgeDraft(owner, previous, files);
  assert.equal(files.length, 2);
  await acknowledgeDraft(owner, b.receipt(), files);
  assert.deepEqual(JSON.parse(openDraft(owner, files).retained).document.strokes, [1, 3]);
});
