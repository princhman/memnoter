// How long a file waits for its reply and how many may, on the object the Worker
// uses, with a clock the test turns.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { CONVERSATION_LIMIT, DEVICE_LIMIT, Inbox, memoryDevices, memoryState, UPLOAD_MS } from "../src/lib/server/conversations/store.ts";

const HOUR = 60 * 60_000;
const file = { name: "a.png", type: "image/png", url: "https://uploads.linear.app/a.png" };

async function upload(store: ReturnType<typeof memoryDevices>, conversation: string, device: string, size = 10, id: string = randomUUID()) {
  const holder = randomUUID();
  const result = await store.reserve(conversation, device, { id, size }, holder);
  if (result === "ok") await store.finish(conversation, device, id, holder, file);
  return { id, result };
}

test("a waiting file is dropped after a day", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-29T12:00:00Z") });
  const store = memoryDevices();
  const { id } = await upload(store, "one", "ada");
  t.mock.timers.tick(UPLOAD_MS - HOUR);
  assert.deepEqual(await store.take("one", "ada", [id], "reply"), [file]);
  await store.giveBack("one", "ada", "reply");
  t.mock.timers.tick(HOUR);
  assert.equal(await store.take("one", "ada", [id], "reply"), null);
});

test("the alarm clears waiting files and later everything", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-29T12:00:00Z") });
  const state = memoryState();
  const inbox = new Inbox(state);
  const call = (path: string, body: object) => inbox.fetch(new Request(`https://inbox${path}`, { method: "POST", body: JSON.stringify(body) }));
  await call("/claim", { device: "ada" });
  await call("/reserve", { device: "ada", id: "f", size: 1, holder: "h" });
  assert.equal(await state.storage.getAlarm(), Date.now() + UPLOAD_MS);
  t.mock.timers.tick(UPLOAD_MS);
  await inbox.alarm();
  assert.deepEqual(await state.storage.get("uploads"), {});
  assert.equal(await state.storage.get("owner"), "ada", "whose it is outlasts the files");
  t.mock.timers.tick(365 * 24 * HOUR);
  await inbox.alarm();
  assert.equal(await state.storage.get("owner"), undefined);
});

test("an upload that stopped can be taken over, and one going on cannot", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-29T12:00:00Z") });
  const store = memoryDevices();
  assert.equal(await store.reserve("one", "ada", { id: "f", size: 10 }, "first"), "ok");
  assert.equal(await store.reserve("one", "ada", { id: "f", size: 10 }, "second"), "busy");
  t.mock.timers.tick(61_000);
  assert.equal(await store.reserve("one", "ada", { id: "f", size: 10 }, "second"), "ok");
  await store.finish("one", "ada", "f", "first", file);
  assert.equal(await store.take("one", "ada", ["f"], "reply"), null, "the first no longer holds it");
});

test("waiting files are limited for a conversation and for a day", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-29T12:00:00Z") });
  const store = memoryDevices();
  for (let i = 0; i < CONVERSATION_LIMIT.files; i++) assert.equal((await upload(store, "one", "ada")).result, "ok");
  assert.equal((await upload(store, "one", "ada")).result, "full");
  for (let i = CONVERSATION_LIMIT.files; i < DEVICE_LIMIT.files; i++) assert.equal((await upload(store, "two", "ada")).result, "ok");
  assert.equal((await upload(store, "three", "ada")).result, "full", "a new conversation gives no more");
  assert.equal((await upload(store, "three", "bob")).result, "ok");
  t.mock.timers.tick(UPLOAD_MS);
  assert.equal((await upload(store, "one", "ada")).result, "ok");

  assert.equal((await upload(store, "big", "cy", CONVERSATION_LIMIT.bytes)).result, "ok");
  assert.equal((await upload(store, "big", "cy", 1)).result, "full");
  assert.equal((await upload(store, "other", "cy", DEVICE_LIMIT.bytes - CONVERSATION_LIMIT.bytes + 1)).result, "full");
});

test("an upload that failed counts for nothing", async () => {
  const store = memoryDevices();
  for (let i = 0; i < DEVICE_LIMIT.files * 2; i++) {
    assert.equal(await store.reserve("one", "ada", { id: `f${i}`, size: 10 }, "h"), "ok");
    await store.release("one", "ada", `f${i}`, "h");
  }
});
