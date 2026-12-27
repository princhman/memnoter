import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('proof mode accepts app entry recordings and rejects fixture recordings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memnoter-proof-entry-'));
  try {
    for (const fixture of [false, true]) {
      const proof = join(directory, fixture ? 'fixture' : 'app');
      const file = join(directory, `${fixture}.test.mjs`);
      await writeFile(file, `
        import assert from 'node:assert/strict';
        import { test } from 'node:test';
        import { browserHarness } from ${JSON.stringify(new URL('./support/browser.mjs', import.meta.url).href)};
        test('recording entry policy', async () => {
          const harness = browserHarness(import.meta.url);
          const server = await harness.createServer({ logLevel: 'silent' });
          await server.listen();
          const browser = await harness.webkit.launch();
          try {
            const unused = await browser.newContext();
            await unused.close();
            const page = await browser.newPage();
            await page.addInitScript(() => window.installTestBridge({ tauri: { invoke: async name => name === 'get_content' ? { state: [], updates: [], files: [] } : [] } }));
            const url = 'http://localhost:' + server.httpServer.address().port + ${JSON.stringify(fixture ? '/tests/browser/contrast.html' : '/')};
            if (${fixture}) {
              await assert.rejects(page.goto(url));
              await assert.rejects(browser.close(), /Proof must use the app entry page/);
            } else {
              await page.goto(url);
              await page.locator('header').waitFor();
              assert.equal(await page.getByRole('button', { name: /TanStack/i }).count(), 0);
              await page.screenshot();
              await browser.close();
            }
          } finally { await server.close(); }
        });
      `);
      const env = { ...process.env, PROOF_DIR: proof, BROWSER: 'chromium' };
      delete env.NODE_TEST_CONTEXT;
      const { stdout } = await promisify(execFile)(process.execPath,
        ['--experimental-strip-types', '--import', './tests/support/register.mjs', '--test', file],
        { env, timeout: 45_000 });
      assert.match(stdout, /pass 1/);
      const files = await readdir(proof);
      assert.equal(files.some(name => name.endsWith('.webm')), false);
      assert.equal(files.some(name => name.endsWith('.gif')), !fixture);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
