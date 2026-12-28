// Splits the test files over CI's shards by how long each file took on CI.
//
// Refresh the times from finished runs that ran the web jobs. Runners differ in
// speed by a third or more, so pass a few runs; each file gets its average:
//   for run in <id> <id> <id>; do gh run view $run --log; done | node tests/support/shards.mjs
// Files without a recorded time count as an average file, so adding, renaming
// or deleting a test file needs no change here.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const timesFile = new URL('./shard-times.json', import.meta.url);

/** How many files each shard runs at once (`--test-concurrency`). */
export const concurrency = 2;

export function testFiles() {
  return readdirSync(new URL('../', import.meta.url)).filter(name => name.endsWith('.test.mjs')).sort();
}

export function recordedTimes() {
  return JSON.parse(readFileSync(timesFile, 'utf8'));
}

// Node starts a shard's files in alphabetical order, whichever slot is free.
function finish(files, seconds) {
  const slots = Array(concurrency).fill(0);
  for (const file of [...files].sort()) slots[slots.indexOf(Math.min(...slots))] += seconds(file);
  return Math.max(...slots);
}

/**
 * Longest file first, each to the shard that would then finish earliest. Then
 * move or swap files out of the slowest shard while that makes it finish sooner.
 */
export function assignShards(files, times, total) {
  const known = files.filter(file => file in times).map(file => times[file]);
  const average = known.length ? known.reduce((sum, time) => sum + time, 0) / known.length : 1;
  const seconds = file => times[file] ?? average;
  const shards = Array.from({ length: total }, () => []);
  const load = shard => shard.reduce((sum, file) => sum + seconds(file), 0);
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))) {
    let best;
    for (const shard of shards) {
      const cost = [finish([...shard, file], seconds), load(shard)];
      if (!best || cost[0] < best.cost[0] || (cost[0] === best.cost[0] && cost[1] < best.cost[1])) best = { shard, cost };
    }
    best.shard.push(file);
  }
  const relieveSlowest = () => {
    const ends = shards.map(shard => finish(shard, seconds)), latest = Math.max(...ends);
    const slowest = shards[ends.indexOf(latest)];
    let best = { end: latest };
    for (const other of shards) {
      if (other === slowest) continue;
      for (const give of slowest) for (const take of [undefined, ...other]) {
        const a = [...slowest.filter(file => file !== give), ...(take ? [take] : [])];
        const b = [...other.filter(file => file !== take), give];
        const end = Math.max(finish(a, seconds), finish(b, seconds));
        if (end < best.end) best = { end, other, a, b };
      }
    }
    if (!best.other) return false;
    shards[shards.indexOf(slowest)] = best.a;
    shards[shards.indexOf(best.other)] = best.b;
    return true;
  };
  while (relieveSlowest());
  return shards.map(shard => shard.sort());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const times = recordedTimes();
  const seen = {};
  for (const [, file, seconds] of readFileSync(0, 'utf8').matchAll(/test file time: (\S+\.test\.mjs) ([\d.]+)s/g)) {
    (seen[file] ??= []).push(Number(seconds));
  }
  if (!Object.keys(seen).length) throw new Error('No test file times in these logs');
  for (const [file, all] of Object.entries(seen)) {
    times[file] = Math.round(all.reduce((sum, time) => sum + time, 0) / all.length * 10) / 10;
  }
  const kept = testFiles().filter(file => file in times).map(file => [file, times[file]]);
  writeFileSync(timesFile, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
  console.log(`Updated ${Object.keys(seen).length} files`);
}
