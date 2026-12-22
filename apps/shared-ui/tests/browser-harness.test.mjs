import assert from 'node:assert/strict';
import test from 'node:test';
import { browserHarness } from './support/browser.mjs';
import { mkdtemp, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('independent harness servers can listen together without choosing ports', async () => {
  const harness = browserHarness(import.meta.url);
  const servers = [];
  try {
    for (let i = 0; i < 2; i++) {
      const server = await harness.createServer({ logLevel: 'silent' });
      assert.equal(server.config.server.watch, null);
      servers.push(server);
      await server.listen();
    }
    const ports = servers.map(server => server.httpServer.address().port);
    assert.notEqual(ports[0], ports[1]);
    for (const port of ports) {
      const response = await fetch(`http://localhost:${port}/editor.html`);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /editor/);
    }
  } finally {
    await Promise.all(servers.map(server => server.close()));
  }
});

test('a failing scenario releases an unclosed harness server and its cache', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memnoter-harness-'));
  try {
    const receipt = join(directory, 'cache.json');
    const child = join(directory, 'failure.test.mjs');
    await writeFile(child, `
      import { test } from 'node:test';
      import { writeFile } from 'node:fs/promises';
      import { browserHarness } from ${JSON.stringify(new URL('./support/browser.mjs', import.meta.url).href)};
      test('intentional scenario failure', async () => {
        const server = await browserHarness(import.meta.url).createServer({ logLevel: 'silent' });
        await server.listen();
        await writeFile(${JSON.stringify(receipt)}, JSON.stringify({ cache: server.config.cacheDir }));
        throw new Error('intentional scenario failure');
      });
    `);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    await assert.rejects(promisify(execFile)(process.execPath, ['--test', child], { env, timeout: 20_000 }),
      error => error.code === 1 && !error.killed && /intentional scenario failure/.test(error.stdout));
    const { cache } = JSON.parse(await readFile(receipt, 'utf8'));
    await assert.rejects(access(cache), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
