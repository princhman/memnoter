import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';

const localBenchmark = fileURLToPath(new URL('../large-note.bench.mjs', import.meta.url));
const latexDiagnostics = fileURLToPath(new URL('../latex-diagnostics.test.mjs', import.meta.url));

export default async function* skipPolicy(events) {
  const rejected = [];
  for await (const { type, data } of events) {
    // shards.mjs reads these lines from CI logs to balance the shards.
    if (type === 'test:summary' && data.file) {
      yield `test file time: ${basename(data.file)} ${(data.duration_ms / 1000).toFixed(1)}s\n`;
    }
    if (!['test:pass', 'test:fail'].includes(type) || (!data.skip && !data.todo)) continue;
    const file = resolve(data.file ?? '');
    const optionalLocalBenchmark = file === localBenchmark
      && data.name === 'real imported note WebKit input-to-paint benchmark';
    const optInLatex = !process.env.MEMNOTER_LATEX_TREE && file === latexDiagnostics
      && data.name === 'real pdfTeX diagnostics in 15/78-page multi-file papers locate errors, navigate, settle warnings and recover';
    if (data.todo || !(optionalLocalBenchmark || optInLatex)) {
      rejected.push(`${data.file}:${data.line}: ${data.name}`);
    }
  }
  if (rejected.length) {
    throw new Error(`Unexpected skipped/todo tests:\n${rejected.join('\n')}`);
  }
}
