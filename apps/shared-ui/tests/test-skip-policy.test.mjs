import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('the CI runner rejects skipped and todo cases without rejecting passing or filtered cases', () => {
  const directory = mkdtempSync(join(tmpdir(), 'memnoter-test-policy-'));
  try {
    const file = join(directory, 'cases.test.mjs');
    const run = (source, args = []) => {
      writeFileSync(file, `import { test } from 'node:test';\n${source}\n`);
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      return spawnSync(process.execPath, ['tests/support/run-ci.mjs', '--skip-benchmark', ...args, file],
        { encoding: 'utf8', timeout: 20_000, env });
    };
    assert.equal(run("test('passes', () => {});").status, 0);
    for (const source of ["test.skip('hidden regression', () => {});", "test.todo('hidden regression');"]) {
      const result = run(source);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Unexpected skipped\/todo tests/);
      assert.match(result.stderr, /hidden regression/);
    }
    const filtered = run("test('selected', () => {}); test('other', () => {});", ['--test-name-pattern=selected']);
    assert.equal(filtered.status, 0, filtered.stderr);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
