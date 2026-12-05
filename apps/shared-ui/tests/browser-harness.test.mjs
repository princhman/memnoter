import assert from 'node:assert/strict';
import test from 'node:test';
import { browserHarness } from './support/browser.mjs';

test('independent harness servers can listen together without choosing ports', async () => {
  const harness = browserHarness(import.meta.url);
  const servers = [];
  try {
    for (let i = 0; i < 2; i++) {
      const server = await harness.createServer({ logLevel: 'silent' });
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
