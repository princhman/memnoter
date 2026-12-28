import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignShards, recordedTimes, testFiles } from './support/shards.mjs';

const sorted = shards => shards.flat().sort();

test('every test file runs in exactly one CI shard, including new and deleted files', () => {
  const files = testFiles(), times = recordedTimes();
  assert.ok(files.includes('ci-shards.test.mjs'));
  assert.deepEqual(sorted(assignShards(files, times, 16)), files);

  const changed = [...files.slice(3), 'brand-new-a.test.mjs', 'brand-new-b.test.mjs'].sort();
  assert.deepEqual(sorted(assignShards(changed, times, 16)), changed);
  assert.deepEqual(sorted(assignShards(files, {}, 16)), files);
});

test('shards agree whatever order files are listed in, and long files are kept apart', () => {
  const times = { 'a.test.mjs': 90, 'b.test.mjs': 80, 'c.test.mjs': 10, 'd.test.mjs': 10 };
  const files = Object.keys(times), shards = assignShards(files, times, 2);
  assert.deepEqual(assignShards([...files].reverse(), times, 2), shards);
  assert.notEqual(shards.findIndex(shard => shard.includes('a.test.mjs')), shards.findIndex(shard => shard.includes('b.test.mjs')));
});
