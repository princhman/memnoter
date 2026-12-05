import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const localBenchmark = fileURLToPath(new URL('../large-note.bench.mjs', import.meta.url));

export default async function* skipPolicy(events) {
  const rejected = [];
  for await (const { type, data } of events) {
    if (!['test:pass', 'test:fail'].includes(type) || (!data.skip && !data.todo)) continue;
    const optionalLocalBenchmark = !data.todo
      && resolve(data.file ?? '') === localBenchmark
      && data.name === 'real imported note WebKit input-to-paint benchmark';
    if (!optionalLocalBenchmark) rejected.push(`${data.file}:${data.line}: ${data.name}`);
  }
  if (rejected.length) {
    throw new Error(`Unexpected skipped/todo tests:\n${rejected.join('\n')}`);
  }
}
