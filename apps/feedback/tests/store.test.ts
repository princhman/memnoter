import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, generateKeyPairSync, privateEncrypt } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions, Response as WorkerResponse } from "miniflare";
import { encryptRecord, decryptRecord } from "../src/lib/server/store/encryption.ts";

const key = randomBytes(32).toString("base64");
const expired = { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: "2000-01-01T00:00:00.000Z" };

test("Workers store persists encrypted state, serialises refreshes, and preserves tokens on failure", async () => {
  const output = await build({
    stdin: {
      contents: `
        export { InstallationStore } from './src/lib/server/store/installation.ts';
        import { publicDecrypt, constants } from 'node:crypto';
        export default { async fetch(request, env) {
          if (new URL(request.url).pathname === '/crypto') {
            const value = publicDecrypt({ key: env.PUBLIC_KEY, padding: constants.RSA_PKCS1_PADDING },
              Buffer.from(await request.text(), 'base64url'));
            return new Response(value);
          }
          return env.INSTALLATION.getByName('portal').fetch(request);
        }};`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true, write: false, format: "esm", platform: "node", target: "es2022",
  });
  const directory = await mkdtemp(join(tmpdir(), "needline-store-test-"));
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let requests = 0;
  let rejectRefresh = false;
  const options = {
    name: "needline-store-test",
    script: output.outputFiles[0].text,
    modules: true,
    compatibilityDate: "2026-09-13",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { INSTALLATION: { className: "InstallationStore", useSQLite: true } },
    bindings: {
      STORE_FILE_ENCRYPTION_KEY: key,
      PUBLIC_CLIENT_ID: "test-client", CLIENT_TOKEN: "test-secret",
      PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
    },
    outboundService: async (request: Request) => {
      requests++;
      assert.equal(request.url, "https://api.linear.app/oauth/token");
      const body = new URLSearchParams(await request.text());
      assert.equal(body.get("refresh_token"), expired.refreshToken);
      assert.equal(body.get("client_id"), "test-client");
      await new Promise(resolve => setTimeout(resolve, 50));
      return rejectRefresh
        ? new WorkerResponse("Unavailable", { status: 503 })
        : WorkerResponse.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
    },
  };
  let worker = new Miniflare({ ...convertV4MiniflareOptions(options), resourcePersistencePath: directory });
  try {
    assert.equal(await (await worker.dispatchFetch("https://test/token/valid")).json(), null);
    const ciphertext = encryptRecord(expired, key);
    assert.equal((await worker.dispatchFetch("https://test/token", { method: "PUT", body: ciphertext })).status, 204);
    const settings = { teamId: "team", labelId: "label" };
    assert.equal((await worker.dispatchFetch("https://test/settings", { method: "PUT", body: encryptRecord(settings, key) })).status, 204);

    const results = await Promise.all(Array.from({ length: 10 }, async () =>
      (await worker.dispatchFetch("https://test/token/valid")).json() as Promise<typeof expired>));
    assert.equal(requests, 1, "concurrent callers must share one refresh");
    for (const result of results) assert.equal(result.accessToken, "new-access");
    const stored = await (await worker.dispatchFetch("https://test/token")).json() as string;
    assert.ok(!stored.includes("new-access"));
    assert.deepEqual(decryptRecord(stored, key), results[0]);
    assert.throws(() => decryptRecord(stored, randomBytes(32).toString("base64")));

    // Existing RSA customer identities signed on Node must verify in workerd.
    const identity = '{"id":"customer"}';
    const signed = privateEncrypt(privateKey, Buffer.from(identity)).toString("base64url");
    assert.equal(await (await worker.dispatchFetch("https://test/crypto", { method: "POST", body: signed })).text(), identity);

    await worker.dispose();
    worker = new Miniflare({ ...convertV4MiniflareOptions(options), resourcePersistencePath: directory });
    assert.deepEqual(await (await worker.dispatchFetch("https://test/token/valid")).json(), results[0]);
    assert.deepEqual(decryptRecord(await (await worker.dispatchFetch("https://test/settings")).json() as string, key), settings);
    assert.equal(requests, 1, "restart must retain refreshed credentials");

    await worker.dispatchFetch("https://test/token", { method: "PUT", body: ciphertext });
    rejectRefresh = true;
    assert.equal((await worker.dispatchFetch("https://test/token/valid")).status, 500);
    assert.equal(await (await worker.dispatchFetch("https://test/token")).json(), ciphertext);
    const invalid = await worker.dispatchFetch("https://test/token", { method: "PUT", body: "corrupt" });
    assert.equal(invalid.status, 500);
    assert.equal(await (await worker.dispatchFetch("https://test/token")).json(), ciphertext);

    // A connected workspace is not replaced...
    const newKey = randomBytes(32).toString("base64");
    const createOnly = { method: "PUT", headers: { "If-None-Match": "*" } };
    assert.equal((await worker.dispatchFetch("https://test/token", { ...createOnly, body: ciphertext })).status, 409);
    // ...until the operator rotates the storage key, which disconnects it.
    await worker.dispose();
    const rotated = { ...options, bindings: { ...options.bindings, STORE_FILE_ENCRYPTION_KEY: newKey } };
    worker = new Miniflare({ ...convertV4MiniflareOptions(rotated), resourcePersistencePath: directory });
    assert.equal(await (await worker.dispatchFetch("https://test/token/valid")).json(), null);
    const replacement = encryptRecord(expired, newKey);
    assert.equal((await worker.dispatchFetch("https://test/token", { ...createOnly, body: replacement })).status, 204);
  } finally {
    await worker.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
