import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import skipPolicy from './support/skip-policy.mjs';
import { fileURLToPath } from 'node:url';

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

test('only the opt-in native LaTeX case can skip when the toolchain is absent', async () => {
  const file = fileURLToPath(new URL('./latex-diagnostics.test.mjs', import.meta.url));
  const name = 'real pdfTeX diagnostics in 15/78-page multi-file papers locate errors, navigate, settle warnings and recover';
  const report = data => skipPolicy([{ type: 'test:pass', data: { file, name, skip: true, ...data } }]).next();
  if (process.env.MEMNOTER_LATEX_TREE) {
    await assert.rejects(report(), /Unexpected skipped/);
  } else {
    assert.equal((await report()).done, true);
  }
  await assert.rejects(report({ name: 'the regular diagnostics test' }), /Unexpected skipped/);
  await assert.rejects(report({ todo: true }), /Unexpected skipped/);
});
