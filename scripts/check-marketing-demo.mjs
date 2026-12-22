import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const ui = join(root, 'apps/shared-ui');
const require = createRequire(join(ui, 'package.json'));
const output = await mkdtemp(join(tmpdir(), 'memnoter-marketing-build-'));
async function files(directory, prefix = '') {
  const result = new Map();
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const relative = join(prefix, entry.name);
    if (entry.isDirectory()) {
      for (const pair of await files(directory, relative)) result.set(...pair);
    } else {
      result.set(relative, createHash('sha256').update(await readFile(join(directory, relative))).digest('hex'));
    }
  }
  return result;
}
try {
  const cli = join(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
  const build = spawnSync(process.execPath, [cli, 'build', '--config', 'vite.marketing-demo.config.ts', '--outDir', output],
    { cwd: ui, stdio: 'inherit' });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error('Marketing editor build failed');
  const expected = await files(output);
  const committed = await files(join(root, 'apps/marketing/editor'));
  const stale = [...new Set([...expected.keys(), ...committed.keys()])]
    .filter(name => expected.get(name) !== committed.get(name));
  if (stale.length) {
    console.error(`Stale marketing editor assets:\n${stale.join('\n')}\nRun bun run --cwd apps/shared-ui build:marketing-demo and include its output.`);
    process.exitCode = 1;
  }
} finally { await rm(output, { recursive: true, force: true }); }
