import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createMockBridge } from "../scripts/mock-bridge.mjs";
import { Bridge, MAX_PAGE_BYTES } from "../src/bridge.ts";
import { formValues, fromValues } from "../src/popup/fields.ts";

const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};

// Holds a port the way an unrelated program would.
const other = createServer((_, response) => response.writeHead(401).end("nope"));
const mock = createMockBridge({ token: "secret" });
const off = createMockBridge({ token: "secret", referencesEnabled: false });
let ports;
let offPort;

before(async () => {
  ports = [await listen(other), await listen(mock.server)];
  offPort = await listen(off.server);
});
after(() => [other, mock.server, off.server].forEach((server) => server.close()));

test("finds the app past a taken port, saves a reference and a page", async () => {
  const { bridge, status } = await Bridge.connect("secret", undefined, ports);
  assert.equal(bridge.port, ports[1]);
  assert.equal(status.referencesEnabled, true);
  assert.equal((await bridge.modules()).modules[0].groups[1].parentId, "g1");
  const csl = { type: "book", title: "T", author: [{ family: "Norman" }], issued: { "date-parts": [[2013]] } };
  const url = "https://a.example";
  const copy = { snapshotHtml: "<p>", readerHtml: "", byline: "", title: "T" };
  const reference = await bridge.reference({ moduleId: "m1", groupId: "g1", csl, url, text: "Said" });
  assert.deepEqual([reference.title, reference.created, reference.hasCopy], ["T", true, false]);
  await bridge.copyReference(reference.referenceId, { url, ...copy });
  assert.equal((await bridge.reference({ moduleId: "m1", csl, url })).hasCopy, true);
  assert.equal(await bridge.findPage({ moduleId: "m1", url }), null);
  const documentId = await bridge.addPage({ moduleId: "m1", csl, url, ...copy });
  assert.equal(await bridge.findPage({ moduleId: "m1", url: `${url}#part` }), documentId);
  assert.deepEqual([mock.references.length, mock.pages.length], [1, 1]);
  await assert.rejects(bridge.reference({ moduleId: "gone", csl, url }), { code: "not_found" });
  await assert.rejects(bridge.addPage({ moduleId: "m1", csl, url, ...copy, snapshotHtml: "x".repeat(MAX_PAGE_BYTES) }), { code: "payload_too_large" });
});

test("says which of not running, wrong token and references off it is", async () => {
  await assert.rejects(Bridge.connect("secret", undefined, [ports[0]]), { code: "not_running" });
  await assert.rejects(Bridge.connect("secret", undefined, [1]), { code: "not_running" });
  await assert.rejects(Bridge.connect("wrong", undefined, [ports[1]]), { code: "unauthorized" });
  const { bridge, status } = await Bridge.connect("secret", undefined, [offPort]);
  assert.equal(status.referencesEnabled, false);
  await assert.rejects(bridge.modules(), { code: "references_disabled" });
});

test("popup edits apply to the citation and untouched names survive", () => {
  const original = { type: "webpage", title: "Old", author: [{ literal: "Acme Labs" }], issued: { "date-parts": [[2020, 3]] }, URL: "https://a.example" };
  const values = formValues(original);
  assert.equal(values.issued, "2020-03");
  assert.deepEqual(fromValues(original, values).author, original.author);
  const edited = fromValues(original, { ...values, title: " New ", author: "Acme Labs\nLee, Ann", issued: "", publisher: "P" });
  assert.equal(edited.title, "New");
  assert.deepEqual(edited.author, [{ literal: "Acme Labs" }, { family: "Lee", given: "Ann" }]);
  assert.equal(edited.issued, undefined);
  assert.equal(edited.publisher, "P");
});
