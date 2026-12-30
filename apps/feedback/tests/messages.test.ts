import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { BASE, memnoterVars, PNG, startPortal, type Portal } from "./support/portal.ts";
import { APP_USER, type MockComment } from "../scripts/mock-linear.ts";

async function until(condition: () => unknown, what: string) {
  for (let i = 0; i < 500; i++) {
    if (await condition()) return;
    await sleep(10);
  }
  assert.fail(`Timed out waiting for ${what}`);
}

const account = generateKeyPairSync("ec", { namedCurve: "P-256" });

/** What the sync server would send for someone signed in there. */
function assertion(email: string, claims: object = {}, key: KeyObject = account.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${part({ alg: "ES256" })}.${part({ email, aud: BASE, iat: now, exp: now + 300, ...claims })}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

describe("conversations in the app", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal({
      ...memnoterVars(),
      REPLY_DELAY_SECONDS: "1",
      ACCOUNT_VERIFICATION_KEY: account.publicKey.export({ type: "spki", format: "pem" }) as string,
    });
    await portal.connect();
  });
  after(() => portal.stop());

  /** One install of the app: its own key and address. */
  function install(key = randomBytes(32).toString("base64url")) {
    const person = portal.visitor();
    const auth = { Authorization: `Bearer ${key}`, Origin: "tauri://localhost" };
    const get = <T = any>(path: string, headers: Record<string, string> = {}) =>
      person.call<T>(path, "GET", undefined, { ...auth, ...headers });
    const post = <T = any>(path: string, body: unknown) => person.call<T>(path, "POST", body, auth);
    const list = async () => (await get("/api/messages")).data.messages as any[];
    const thread = async (id: string) => (await get(`/api/messages/${id}`)).data;
    const file = (url: string, headers: Record<string, string> = {}) => person.request(url, { headers: { ...auth, ...headers } });
    /** Uploads a file for a reply and says what came of it. */
    async function put(conversation: string, name: string, bytes: Uint8Array, { id = randomUUID(), type = "application/octet-stream" } = {}) {
      const response = await person.request(`/api/messages/${conversation}/files/${id}?name=${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { ...auth, "Content-Type": type, "Content-Length": String(bytes.length) },
        body: bytes,
      } as any);
      const data = (await response.json()) as { ok?: boolean; error?: string };
      return { id, status: response.status, error: data.error };
    }
    const reply = (conversation: string, body: object) =>
      post(`/api/messages/${conversation}/replies`, { id: randomUUID(), ...body });

    async function write(overrides: Record<string, unknown> = {}) {
      const body = portal.feedback(overrides);
      const response = await post("/api/feedback", body);
      assert.equal(response.status, 201);
      const issue = portal.mock.issues.at(-1)!;
      const root = portal.mock.comments.find((comment) => comment.issueId === issue.id && !comment.parentId && comment.userId === APP_USER)!;
      return { body, issue, root };
    }
    async function open(overrides: Record<string, unknown> = {}) {
      const sent = await write(overrides);
      const [{ id }] = await list();
      return { ...sent, id };
    }
    return { get, post, list, thread, file, write, open, put, reply, auth };
  }

  const answer = (root: MockComment, body: string, fields: Partial<MockComment> = {}) =>
    portal.mock.addComment({ issueId: root.issueId, parentId: root.id, body, ...fields });
  /** A team comment, delivered and marked as sent. */
  async function send(root: MockComment, body: string) {
    const comment = answer(root, body);
    assert.equal(await portal.deliver(comment), 200);
    await until(() => comment.reactions.length, `a check mark on ${body}`);
    return comment;
  }

  test("every app endpoint can be called from each of the apps’ origins", async () => {
    // Desktop on macOS and Linux, on Windows, the iOS web view and the desktop dev server.
    for (const Origin of ["tauri://localhost", "http://tauri.localhost", "memnoter-app://localhost", "http://localhost:1420"]) {
      const app = install();
      const caller = portal.visitor();
      const cors = (response: { headers: { get(name: string): string | null } }, what: string) =>
        assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*", `${what} from ${Origin}`);
      const id = randomUUID();
      for (const [method, path] of [
        ["POST", "/api/feedback"],
        ["PUT", `/api/feedback/${id}/video`],
        ["GET", "/api/messages"],
        ["GET", `/api/messages/${id}`],
        ["POST", `/api/messages/${id}/replies`],
        ["POST", `/api/messages/${id}/read`],
        ["GET", `/api/messages/${id}/files/${"0".repeat(32)}`],
      ]) {
        const preflight = await caller.request(path, {
          method: "OPTIONS",
          headers: { Origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization,content-type" },
        });
        assert.equal(preflight.status, 204, `${method} ${path}`);
        cors(preflight, path);
        assert.match(preflight.headers.get("Access-Control-Allow-Headers")!, /Content-Type, Authorization/);
        assert.match(preflight.headers.get("Access-Control-Allow-Methods")!, /GET, POST, PUT/);
      }
      // The answers carry it too, errors included.
      const headers = { ...app.auth, Origin };
      const saved = await caller.call("/api/feedback", "POST", portal.feedback(), headers);
      assert.equal(saved.status, 201);
      cors(saved, "sending");
      cors(await caller.call("/api/messages", "GET", undefined, headers), "the list");
      cors(await caller.call(`/api/messages/${id}`, "GET", undefined, headers), "a missing conversation");
      cors(await caller.call("/api/messages", "GET", undefined, { Origin }), "a missing key");
    }
  });

  test("an install sees what it sent, and nobody else's", async () => {
    const [ada, bob] = [install(), install()];
    const calls = portal.mock.operations.length;
    assert.deepEqual(await ada.list(), []);
    assert.equal(portal.mock.operations.length, calls, "an install with nothing costs Linear nothing");

    const sent = await ada.write({ message: "Ada’s cards vanished\nTwice.", email: "ada@example.com" });
    await bob.write({ message: "Bob’s PDF is blank" });
    const [mine] = await ada.list();
    assert.deepEqual([mine.title, mine.status, mine.unread], ["Ada’s cards vanished", "received", false]);
    assert.ok(![sent.issue.id, sent.issue.identifier, sent.root.id].includes(mine.id));
    assert.deepEqual((await ada.list()).length, 1);
    assert.deepEqual((await ada.thread(mine.id)).entries.map((entry: any) => [entry.from, entry.text]), [["you", "Ada’s cards vanished\nTwice."]]);

    for (const other of [bob, install()]) {
      for (const [path, body] of [
        ["", undefined],
        ["/replies", { id: randomUUID(), text: "Let me in" }],
        ["/read", { at: new Date().toISOString() }],
      ] as const) {
        const url = `/api/messages/${mine.id}${path}`;
        const response = body ? await other.post(url, body) : await other.get(url);
        const unknown = body
          ? await other.post(url.replace(mine.id, randomUUID()), body)
          : await other.get(`/api/messages/${randomUUID()}`);
        assert.deepEqual([response.status, response.data], [404, unknown.data], `${path} of someone else’s`);
      }
    }
    assert.ok(!portal.mock.comments.some((comment) => comment.body.includes("Let me in")));

    const nobody = portal.visitor();
    assert.equal((await nobody.call("/api/messages")).status, 401);
    assert.equal((await nobody.call("/api/messages", "GET", undefined, { Authorization: "Bearer short" })).status, 401);
    const preflight = await nobody.request(`/api/messages/${mine.id}/replies`, {
      method: "OPTIONS",
      headers: { Origin: "tauri://localhost", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("Access-Control-Allow-Headers")!, /Authorization/);

    // Knowing another install's message id does not take over its conversation.
    assert.equal((await bob.post("/api/feedback", sent.body)).status, 201);
    assert.equal((await bob.list()).length, 1);
    // An older app sends no key, and nothing changes for it.
    assert.equal((await nobody.call("/api/feedback", "POST", portal.feedback(), { Origin: "null" })).status, 201);
  });

  test("without an address the whole exchange happens in the app", async () => {
    const app = install();
    const { root, issue } = await app.write({ message: "Audio cards are silent" });
    assert.match(root.body, /^Reply in this thread to answer them in the app\./);
    assert.match(root.body, /only see it there/);

    const mail = portal.mail.length;
    const reply = answer(root, "Fixed in **0.9.2**.");
    assert.equal(await portal.deliver(reply), 200);
    const [{ id }] = await app.list();
    assert.deepEqual((await app.thread(id)).entries.length, 1, "nothing shows before the wait is over");
    await until(() => reply.reactions.length, "the check mark");
    assert.equal(portal.mail.length, mail, "there is nobody to email");

    const [listed] = await app.list();
    assert.deepEqual([listed.status, listed.unread], ["answered", true]);
    const entry = (await app.thread(id)).entries[1];
    assert.deepEqual([entry.from, entry.author, entry.text], ["team", "Alex", "Fixed in 0.9.2."]);
    for (const time of [entry.at, (await app.list())[0].updatedAt]) assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const read = async (at: string) => assert.equal((await app.post(`/api/messages/${id}/read`, { at })).status, 200);
    const unread = async () => (await app.list())[0].unread;
    await read(new Date(Date.parse(entry.at) - 1).toISOString());
    assert.equal(await unread(), true, "not yet read up to the answer");
    await read(entry.at);
    assert.equal(await unread(), false);
    await read("2020-01-01T00:00:00.000Z");
    assert.equal(await unread(), false, "it never moves back");
    await read("2999-01-01T00:00:00.000Z");
    assert.equal((await app.post(`/api/messages/${id}/read`, { at: "yesterday" })).status, 400);

    await send(root, "Anything new?");
    assert.equal(await unread(), true, "a time in the future does not hide what comes later");

    const mine = { id: randomUUID(), text: "Still silent @alex <b>here</b>\nsecond line" };
    const post = () => app.post(`/api/messages/${id}/replies`, mine);
    const responses = [await post(), await post(), await post()];
    assert.deepEqual(responses.map((response) => response.status), [201, 201, 201]);
    const filed = portal.mock.comments.filter((comment) => comment.body.startsWith("Answered in the app:"));
    assert.deepEqual([filed.length, filed[0].parentId, filed[0].issueId], [1, root.id, issue.id]);
    // The app's own comment is not sent back to anyone.
    assert.equal(await portal.deliver(filed[0]), 200);
    const after = await app.thread(id);
    assert.equal(after.status, "received");
    assert.equal(after.entries.at(-1).text, mine.text);
    assert.equal(after.entries.at(-1).from, "you");

    assert.equal((await app.post(`/api/messages/${id}/replies`, { id: randomUUID(), text: " " })).status, 400);
    assert.equal((await app.post(`/api/messages/${id}/replies`, { id: randomUUID(), text: "x".repeat(5001) })).status, 400);
    assert.equal((await app.post(`/api/messages/${id}/replies`, { id: "one", text: "Hi" })).status, 400);

    // Marked as a duplicate, it carries on, and follows the other issue.
    const canonical = portal.mock.addIssue({ title: "Known issue" });
    portal.mock.markDuplicate(issue.id, canonical.id);
    await send(root, "We know this one.");
    assert.equal((await app.list())[0].status, "answered");
    assert.equal((await app.thread(id)).entries[0].text, "Audio cards are silent");
    canonical.stateType = "completed";
    assert.equal((await app.list())[0].status, "done");
  });

  test("only what was sent to them shows, and a deleted reply goes", async () => {
    const app = install();
    const { root, issue } = await app.write({ message: "Export fails", email: "eve@example.com" });
    issue.title = "Secret internal title";
    portal.mock.addComment({ issueId: issue.id, body: "Private note on the issue" });
    answer(root, "Never delivered to the portal");
    for (const [body, fields] of [
      ["From a guest", { userId: "user-guest" }],
      ["See https://linear.app/acme/issue/MEM-1/secret-title", {}],
    ] as const) {
      const comment = answer(root, body, fields);
      const notes = portal.mock.comments.length;
      assert.equal(await portal.deliver(comment), 200);
      await until(() => portal.mock.comments.length > notes, "the note");
    }
    const sent = await send(root, "Which format?");
    assert.equal(portal.mail.at(-1)!.to, "eve@example.com", "with an address it goes to both");

    const [{ id }] = await app.list();
    const seen = JSON.stringify([await app.list(), await app.thread(id)]);
    for (const hidden of ["Private note", "Never delivered", "From a guest", "secret-title", "Not sent", "Secret internal", issue.identifier, "eve@"]) {
      assert.ok(!seen.includes(hidden), hidden);
    }
    assert.deepEqual((await app.thread(id)).entries.map((entry: any) => entry.text), ["Export fails", "Which format?"]);

    portal.mock.deleteComment(sent.id);
    assert.deepEqual((await app.thread(id)).entries.map((entry: any) => entry.text), ["Export fails"]);
  });

  test("files are served from here, only to whoever may read them", async () => {
    const app = install();
    const { root } = await app.write({ screenshot: { type: "image/png", data: PNG.toString("base64") } });
    const log = portal.mock.addFile("crash log.txt", "text/plain", Buffer.from("boom"));
    await send(root, `Here is what we saw\n\n[crash log.txt](${log})`);
    const [{ id }] = await app.list();
    const view = await app.thread(id);
    const files = view.entries.flatMap((entry: any) => entry.files);
    assert.deepEqual(files.map((file: any) => [file.name, file.type]), [["screenshot.png", "image/png"], ["crash log.txt", "text/plain"]]);
    assert.ok(!JSON.stringify(view).includes("linear.app"));
    assert.ok(files.every((file: any) => file.url.startsWith(`/api/messages/${id}/files/`)));

    const image = await app.file(files[0].url);
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
    assert.equal(image.headers.get("Content-Type"), "image/png");
    assert.match(image.headers.get("Content-Disposition")!, /^inline; /);
    assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(image.headers.get("Access-Control-Allow-Origin"), "*");
    const text = await app.file(files[1].url);
    assert.equal(await text.text(), "boom");
    assert.match(text.headers.get("Content-Disposition")!, /^attachment; filename\*=UTF-8''crash%20log\.txt$/);

    const other = install();
    const theirs = await other.write();
    assert.ok(theirs);
    const [{ id: otherId }] = await other.list();
    assert.equal((await other.file(files[0].url)).status, 404);
    assert.equal((await other.file(files[0].url.replace(id, otherId))).status, 404);
    assert.equal((await portal.visitor().request(files[0].url)).status, 401);
  });

  test("a recording sent without the key appears in the message it belongs to", async () => {
    const app = install();
    const { body } = await app.write({ message: "The editor freezes" });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);
    const uploaded = await portal.visitor().request(`/api/feedback/${body.id}/video`, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(mp4.length), Origin: "tauri://localhost" },
      body: mp4,
    } as any);
    assert.equal(uploaded.status, 201);
    const [{ id }] = await app.list();
    const [original] = (await app.thread(id)).entries;
    assert.deepEqual(original.files.map((file: any) => [file.name, file.type]), [["recording.mp4", "video/mp4"]]);
    const video = await app.file(original.files[0].url);
    assert.deepEqual(Buffer.from(await video.arrayBuffer()), mp4);
  });

  const filler = (head: string | number[], length = 64) => Buffer.concat([Buffer.from(head as any), Buffer.alloc(length)]);
  const MP4 = filler([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
  const PDF = Buffer.from("%PDF-1.7\nA page");
  const LOG = Buffer.from("first line\nsecond line \u2014 ünïcode\n".repeat(400));
  const uploaded = () => portal.mock.uploads.size;

  test("files are uploaded, then sent with a reply", async () => {
    const app = install();
    const { id, root } = await app.open({ message: "Import loses pictures" });
    // Text as text/plain from another origin is handled as an upload, not a form post.
    const sent = [
      await app.put(id, "shot.png", PNG, { type: "image/png" }),
      await app.put(id, "report", PDF, { type: "application/pdf" }),
      await app.put(id, "my debug.log", LOG, { type: "text/plain" }),
      await app.put(id, "clip.mov", MP4, { type: "video/quicktime" }),
    ];
    assert.deepEqual(sent.map((file) => [file.status, file.error]), Array(4).fill([201, undefined]));
    assert.equal((await app.thread(id)).entries.length, 1, "nothing shows before the reply");

    const count = uploaded();
    assert.equal((await app.put(id, "shot.png", PNG, { id: sent[0].id })).status, 201);
    assert.equal(uploaded(), count, "a repeat is not uploaded again");

    const answer = { id: randomUUID(), text: "Here they are", files: sent.map((file) => file.id) };
    const post = () => app.post(`/api/messages/${id}/replies`, answer);
    assert.deepEqual([(await post()).status, (await post()).status], [201, 201]);
    const filed = portal.mock.comments.filter((comment) => comment.parentId === root.id);
    assert.equal(filed.length, 1);
    assert.match(
      filed[0].body,
      /^Answered in the app:\n\n> \u200bHere they are\n\n!\[shot\.png\]\(\S+\)\n\n\[report\.pdf\]\(\S+\)\n\n\[my debug\.log\]\(\S+\)\n\n\[clip\.mov\.mp4\]\(\S+\)$/,
    );

    const view = await app.thread(id);
    const entry = view.entries[1];
    assert.deepEqual([entry.from, entry.text], ["you", "Here they are"]);
    assert.deepEqual(
      entry.files.map((file: any) => [file.name, file.type]),
      [["shot.png", "image/png"], ["report.pdf", "application/pdf"], ["my debug.log", "text/plain"], ["clip.mov.mp4", "video/mp4"]],
    );
    assert.ok(!JSON.stringify(view).includes("linear.app"));
    for (const [index, bytes] of [PNG, PDF, LOG, MP4].entries()) {
      // The test runtime would otherwise compress text on the way out, as no-transform asks Cloudflare not to.
      const response = await app.file(entry.files[index].url, { "Accept-Encoding": "identity" });
      assert.match(response.headers.get("Cache-Control")!, /no-transform/);
      assert.deepEqual(
        [response.status, response.headers.get("Content-Type"), response.headers.get("Content-Length")],
        [200, entry.files[index].type, String(bytes.length)],
      );
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    }

    const reused = await app.reply(id, { text: "Again", files: [sent[0].id] });
    assert.deepEqual([reused.status, reused.data.error], [400, "One of the files is not there to send. Attach it again."]);
  });

  test("a part of a file can be asked for, whether or not Linear cuts it", async () => {
    const app = install();
    const { id } = await app.open();
    const file = await app.put(id, "debug.log", LOG);
    assert.equal((await app.reply(id, { files: [file.id] })).status, 201);
    const [{ url }] = (await app.thread(id)).entries[1].files;
    for (const servesRanges of [false, true]) {
      portal.mock.servesRanges = servesRanges;
      const part = await app.file(url, { Range: "bytes=6-20000" });
      const end = Math.min(20000, LOG.length - 1);
      assert.deepEqual(
        [part.status, part.headers.get("Content-Range"), part.headers.get("Content-Length")],
        [206, `bytes 6-${end}/${LOG.length}`, String(end - 5)],
      );
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), LOG.subarray(6, end + 1));
    }
    portal.mock.servesRanges = false;
    const tail = await app.file(url, { Range: "bytes=-5" });
    assert.deepEqual(Buffer.from(await tail.arrayBuffer()), LOG.subarray(-5));
    assert.equal((await app.file(url, { Range: `bytes=${LOG.length}-` })).status, 416);
  });

  test("files alone are a reply, and nothing at all is not", async () => {
    const app = install();
    const { id } = await app.open();
    const file = await app.put(id, "shot.png", PNG);
    assert.equal((await app.reply(id, { text: "", files: [file.id] })).status, 201);
    const entry = (await app.thread(id)).entries[1];
    assert.deepEqual([entry.from, entry.text, entry.files.length], ["you", "", 1]);
    for (const empty of [{ text: "" }, { text: " ", files: [] }, {}]) {
      assert.equal((await app.reply(id, empty)).status, 400);
    }
    const many = await app.reply(id, { text: "Six", files: Array.from({ length: 6 }, () => randomUUID()) });
    assert.deepEqual([many.status, many.data.error], [400, "Attach at most 5 files to a reply."]);
    assert.equal((await app.reply(id, { text: "Bad", files: ["shot.png"] })).status, 400);
    assert.equal((await app.reply(id, { text: "Unknown", files: [randomUUID()] })).status, 400);
  });

  test("nobody can use a file or a conversation that is not theirs", async () => {
    const [ada, bob] = [install(), install()];
    const mine = (await ada.open()).id;
    const theirs = (await bob.open()).id;
    const file = await ada.put(mine, "shot.png", PNG);
    const count = uploaded();
    assert.equal((await bob.put(mine, "shot.png", PNG)).status, 404);
    assert.equal((await bob.put(mine, "shot.png", PNG, { id: file.id })).status, 404);
    assert.equal((await bob.reply(mine, { files: [file.id] })).status, 404);
    assert.equal((await bob.reply(theirs, { files: [file.id] })).status, 400);
    assert.equal(uploaded(), count);
    const nobody = await portal.visitor().request(`/api/messages/${mine}/files/${randomUUID()}`, {
      method: "PUT",
      headers: { "Content-Type": "text/plain", "Content-Length": "2", Origin: "tauri://localhost" },
      body: "hi",
    } as any);
    assert.equal(nobody.status, 401);
    // A file uploaded to one conversation is not there in another.
    await ada.write({ message: "A second thing" });
    const second = (await ada.list()).find((message) => message.id !== mine).id;
    assert.equal((await ada.reply(second, { files: [file.id] })).status, 400);
    assert.equal((await ada.reply(mine, { files: [file.id] })).status, 201);

    const preflight = await portal.visitor().request(`/api/messages/${mine}/files/${file.id}?name=a.txt`, {
      method: "OPTIONS",
      headers: { Origin: "tauri://localhost", "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "authorization,content-type" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
    assert.match(preflight.headers.get("Access-Control-Allow-Methods")!, /PUT/);
    assert.match(preflight.headers.get("Access-Control-Allow-Headers")!, /Content-Type, Authorization/);
  });

  test("the bytes decide what a file is, and how large it may be", async () => {
    const app = install();
    const { id } = await app.open();
    const count = uploaded();
    const zip = filler([0x50, 0x4b, 3, 4, 0, 0, 0, 0]);
    for (const [name, type] of [["photo.png", "image/png"], ["notes.txt", "text/plain"], ["clip.mp4", "video/mp4"]]) {
      const refused = await app.put(id, name, zip, { type });
      assert.deepEqual([refused.status, refused.error], [415, "Attach an image, an MP4, MOV or WebM video, a PDF or a plain text file."]);
    }
    assert.equal(uploaded(), count, "Linear is not asked for room");
    // Text that turns into something else further on is caught on the way through.
    const late = Buffer.concat([Buffer.alloc(9000, "a"), Buffer.alloc(10)]);
    assert.equal((await app.put(id, "late.txt", late)).status, 415);

    const big = await app.put(id, "big.png", Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]));
    assert.deepEqual([big.status, big.error], [413, "Videos must be 50 MB or smaller, and images, PDFs and text files 20 MB."]);
    assert.equal((await app.put(id, "long.mp4", Buffer.concat([MP4, Buffer.alloc(50 * 1024 * 1024)]))).status, 413);
    const video = await app.put(id, "long.mp4", Buffer.concat([MP4, Buffer.alloc(21 * 1024 * 1024)]));
    assert.equal(video.status, 201, "a video may be larger than the other kinds");
  });

  test("an upload that failed can be tried again", async () => {
    const app = install();
    const { id } = await app.open();
    portal.mock.fail("PUT upload");
    const failed = await app.put(id, "shot.png", PNG);
    assert.equal(failed.status, 503);
    assert.equal((await app.reply(id, { files: [failed.id] })).status, 400);
    assert.equal((await app.put(id, "shot.png", PNG, { id: failed.id })).status, 201);
    // A reply that could not be filed leaves its files for the next try.
    const answer = { id: randomUUID(), text: "", files: [failed.id] };
    portal.mock.fail("ConversationAnswerCreate");
    assert.equal((await app.post(`/api/messages/${id}/replies`, answer)).status, 503);
    assert.equal((await app.post(`/api/messages/${id}/replies`, answer)).status, 201);
  });

  test("an answer by email shows as theirs, one from another address does not", async () => {
    const app = install();
    const { root } = await app.write({ message: "Sync loops", email: "kim@example.com" });
    await send(root, "Since when?");
    const references = portal.mail.at(-1)!.headers!.References;
    const from = (address: string, text: string) =>
      portal.email(
        address,
        "support@memnoter.test",
        [`From: ${address}`, "To: support@memnoter.test", "Subject: Re: your message", `Message-ID: <${randomUUID()}@mail>`, `References: ${references}`, "", text].join("\r\n"),
      );
    await from("kim@example.com", "Since Tuesday.");
    await from("boss@example.com", "Forwarded to me.");
    const [{ id, status }] = await app.list();
    assert.equal(status, "received");
    assert.deepEqual(
      (await app.thread(id)).entries.map((entry: any) => [entry.from, entry.text]),
      [["you", "Sync loops"], ["team", "Since when?"], ["you", "Since Tuesday."]],
    );
  });

  test("a signed-in sync account sees every conversation for its address", async () => {
    const first = install();
    await first.write({ message: "From the first laptop", email: "Lee@Example.com" });
    const second = install();
    const signed = { "X-Memnoter-Account": assertion("lee@example.com") };
    const found = await second.get("/api/messages", signed);
    assert.deepEqual(found.data.messages.map((message: any) => message.title), ["From the first laptop"]);
    assert.equal((await second.get(`/api/messages/${found.data.messages[0].id}`, signed)).status, 200);
    assert.equal((await second.get(`/api/messages/${found.data.messages[0].id}`)).status, 404);
    assert.deepEqual((await second.get("/api/messages", { "X-Memnoter-Account": assertion("le@example.com") })).data.messages, []);

    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const now = Math.floor(Date.now() / 1000);
    for (const bad of [
      assertion("lee@example.com", {}, other.privateKey),
      assertion("lee@example.com", { exp: now - 1 }),
      assertion("lee@example.com", { exp: now + 3600 }),
      assertion("lee@example.com", { aud: "https://sync.memnoter.test" }),
      "lee@example.com",
    ]) {
      assert.equal((await second.get("/api/messages", { "X-Memnoter-Account": bad })).status, 401, bad);
    }
  });

  test("a comment by someone else that reads like a thread is nobody's conversation", async () => {
    await install().write({ message: "A real one", email: "mia@example.com" });
    const root = portal.mock.comments.find((comment) => !comment.parentId && comment.body.includes("mia@example.com"))!;
    portal.mock.addComment({ issueId: root.issueId, body: root.body });
    const { data } = await install().get("/api/messages", { "X-Memnoter-Account": assertion("mia@example.com") });
    assert.deepEqual(data.messages.map((message: any) => message.title), ["A real one"]);
  });
});

test("a page comes with its own data, for its reader only and safe to embed", async () => {
  const portal = await startPortal();
  try {
    await portal.connect();
    const message = "Broken </script><script>alert(1)</script> $& twice";
    const visitor = portal.visitor();
    await visitor.call("/api/feedback", "POST", portal.feedback({ email: "kim@example.com", message }), { Origin: "null" });
    const answers = async (who: typeof visitor, path: string) => {
      const html = await (await who.request(path)).text();
      assert.ok(!html.includes("<script>alert"));
      return JSON.parse(/id="answers">(.*?)<\/script>/s.exec(html)![1]);
    };
    const stranger = await answers(portal.visitor(), "/conversations");
    assert.deepEqual([Object.keys(stranger), stranger["/api/session"].user], [["/api/session"], null]);

    await visitor.signIn("kim@example.com");
    const { conversations, threads } = (await answers(visitor, "/conversations"))["/api/conversations"];
    assert.equal(threads[0].entries[0].text, message);
    const path = `/conversations/${conversations[0].id}`;
    assert.deepEqual((await answers(visitor, path))[`/api${path}`], threads[0]);
    assert.deepEqual((await answers(visitor, "/"))["/api/board"], { items: [] });

    // Linear being away leaves the page to ask for itself.
    portal.mock.fail("ConversationRoots");
    assert.deepEqual(Object.keys(await answers(visitor, "/conversations")), ["/api/session"]);
  } finally {
    await portal.stop();
  }
});

test("without a verification key an account assertion is ignored", async () => {
  const portal = await startPortal();
  try {
    await portal.connect();
    await portal.visitor().call("/api/feedback", "POST", portal.feedback({ email: "lee@example.com" }), { Origin: "null" });
    const response = await portal.visitor().call("/api/messages", "GET", undefined, {
      Authorization: `Bearer ${randomBytes(32).toString("base64url")}`,
      "X-Memnoter-Account": assertion("lee@example.com"),
    });
    assert.deepEqual([response.status, response.data], [200, { messages: [] }]);
  } finally {
    await portal.stop();
  }
});
