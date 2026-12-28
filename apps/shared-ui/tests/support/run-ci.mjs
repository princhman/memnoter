import { spawnSync } from 'node:child_process';
import { assignShards, concurrency, recordedTimes, testFiles } from './shards.mjs';

const rawArgs = process.argv.slice(2);
const skipBenchmark = rawArgs.includes('--skip-benchmark');
const args = rawArgs.filter(arg => arg !== '--skip-benchmark');
const shard = args.find(arg => arg.startsWith('--test-shard='));
const [, index, total] = shard?.match(/^--test-shard=(\d+)\/(\d+)$/)?.map(Number) ?? [];
if (shard && !(index >= 1 && index <= total)) throw new Error(`Invalid shard: ${shard}`);
const run = files => spawnSync(process.execPath, [
  '--experimental-strip-types', '--import', './tests/support/register.mjs',
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=./tests/support/skip-policy.mjs', '--test-reporter-destination=stderr',
  '--test', `--test-concurrency=${concurrency}`, '--test-timeout=240000', ...files,
], { stdio: 'inherit' }).status ?? 1;

// Never retry failures: a successful rerun must not hide a broken first run.
let selected = args;
if (!args.some(arg => !arg.startsWith('--'))) {
  // Balance whole-suite shards by measured time; Node's own split ignores it.
  const files = shard ? assignShards(testFiles(), recordedTimes(), total)[index - 1] : testFiles();
  if (!files.length) throw new Error(`No test files for ${shard ?? 'the suite'}`);
  selected = [...args.filter(arg => arg !== shard), ...files.map(file => `tests/${file}`)];
}
const status = run(selected);
if (status !== 0) process.exit(status);
// The benchmark runs once, including when CI splits the suite into shards.
if (!skipBenchmark && (!shard || shard.startsWith('--test-shard=1/'))) {
  process.exit(run(['tests/copy-large-note.bench.mjs']));
}
