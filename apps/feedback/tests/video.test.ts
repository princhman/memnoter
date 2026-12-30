import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Agent, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { BASE, memnoterVars, startPortal, type Portal } from "./support/portal.ts";
import { LEASE_MS, step } from "../src/lib/server/video-claim-rules.ts";

const MB = 1024 * 1024;

function recording(size: number, container: "mp4" | "mov" | "webm" = "mp4") {
  const bytes = randomBytes(size);
  if (container === "webm") bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
  else {
    bytes.set([0, 0, 0, 0x20]);
    bytes.write(container === "mp4" ? "ftypisom" : "ftypqt  ", 4, "latin1");
  }
  return bytes;
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("feedback video", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());
  afterEach(() => {
    portal.mock.failures.clear();
    portal.mock.onUpload = null;
  });

  /** Sends feedback as the app does, and returns its client id and Linear issue. */
  async function sent() {
    const body = portal.feedback({ message: `Video ${randomUUID()}` });
    const response = await portal.visitor().call("/api/feedback", "POST", body, { Origin: "null" });
    assert.equal(response.status, 201);
    return { id: body.id, issue: portal.mock.issues.at(-1)! };
  }

  // dispatchFetch streams bodies without a length, so this speaks HTTP itself.
  async function put(id: string, bytes: Uint8Array, type = "video/mp4", ip = address()) {
    const response = await raw(
      id,
      { "Content-Type": type, "Content-Length": String(bytes.length), Origin: "tauri://localhost", "CF-Connecting-IP": ip },
      (request) => request.end(bytes),
    );
    assert.equal(response.headers["access-control-allow-origin"], "*");
    for (const secret of ["uploads.linear", "MEM-", "team-mem"]) assert.ok(!response.text.includes(secret), secret);
    return { status: response.status, data: JSON.parse(response.text) };
  }

  const commentsOn = (issueId: string) => portal.mock.comments.filter((comment) => comment.issueId === issueId);
  const received = () => [...portal.mock.uploads.values()].filter((upload) => upload.bytes);

  let addresses = 0;
  const address = () => `172.16.${Math.floor(++addresses / 250)}.${addresses % 250}`;

  /** A request whose headers say whatever we like. */
  function raw(
    id: string,
    headers: Record<string, string>,
    send: (request: ReturnType<typeof httpRequest>) => void,
    agent: Agent | false = false,
  ) {
    return new Promise<{ status: number; text: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
      const request = httpRequest(
        new URL(`/api/feedback/${id}/video`, portal.url),
        { method: "PUT", agent, headers: { "Content-Type": "video/mp4", "CF-Connecting-IP": address(), ...headers } },
        (response) => {
          let text = "";
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () => resolve({ status: response.statusCode!, text, headers: response.headers }));
        },
      );
      request.on("error", reject);
      send(request);
    });
  }

  test("answers the preflight for PUT", async () => {
    const response = await portal.visitor().request(`/api/feedback/${randomUUID()}/video`, {
      method: "OPTIONS",
      headers: { Origin: "http://tauri.localhost", "Access-Control-Request-Method": "PUT" },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    assert.match(response.headers.get("Access-Control-Allow-Methods")!, /PUT/);
    assert.match(response.headers.get("Access-Control-Allow-Headers")!, /Content-Type/);
    assert.equal(response.headers.get("Access-Control-Allow-Credentials"), null);
  });

  test("adds the recording as a comment and leaves the description alone", async () => {
    for (const [container, type] of [["mp4", "video/mp4"], ["mov", "video/quicktime"], ["webm", "video/webm;codecs=vp9"]] as const) {
      const { id, issue } = await sent();
      issue.description = "Edited by the team";
      const bytes = recording(64 * 1024, container);
      const response = await put(id, bytes, type);
      assert.deepEqual([response.status, response.data], [201, { ok: true }], container);
      const [comment, ...others] = commentsOn(issue.id);
      assert.equal(others.length, 0);
      assert.match(comment.body, new RegExp(`!\\[recording\\.${container}\\]\\(https://uploads\\.linear\\.app/`));
      assert.equal(issue.description, "Edited by the team");
      assert.equal(sha(received().at(-1)!.bytes!), sha(bytes));
    }
  });

  test("takes a recording of exactly 50 MB and passes it on as it arrives", async () => {
    const { id, issue } = await sent();
    const bytes = recording(50 * MB);
    let started!: () => void;
    const uploading = new Promise<void>((resolve) => (started = resolve));
    portal.mock.onUpload = () => started();
    let finished = false;
    const response = await raw(id, { "Content-Length": String(bytes.length) }, async (request) => {
      request.write(bytes.subarray(0, 4 * MB));
      // Only possible if the Worker forwards before it has the whole file.
      await uploading;
      finished = true;
      request.end(bytes.subarray(4 * MB));
    });
    assert.equal(response.status, 201, response.text);
    assert.ok(finished);
    assert.equal(received().at(-1)!.bytes!.length, 50 * MB);
    assert.equal(sha(received().at(-1)!.bytes!), sha(bytes));
    assert.equal(commentsOn(issue.id).length, 1);
  });

  test("refuses anything over the limit and names it", async () => {
    const { id, issue } = await sent();
    const uploads = portal.mock.uploads.size;
    const honest = await put(id, recording(50 * MB + 1));
    assert.deepEqual([honest.status, honest.data], [413, { error: "The video must be 50 MB or smaller." }]);
    const declared = await raw(id, { "Content-Length": String(200 * MB) }, (request) => request.write(recording(1024)));
    assert.equal(declared.status, 413);
    assert.equal(portal.mock.uploads.size, uploads);
    assert.equal(commentsOn(issue.id).length, 0);
  });

  test("never passes on more than the declared length", async () => {
    const { id } = await sent();
    const bytes = recording(3 * MB);
    const response = await raw(id, { "Content-Length": "1000" }, (request) => request.end(bytes));
    assert.equal(response.status, 201, response.text);
    assert.equal(received().at(-1)!.bytes!.length, 1000);
  });

  test("keeps nothing when the file stops short of its declared length", async () => {
    const { id, issue } = await sent();
    const bytes = recording(2 * MB);
    await new Promise<void>((resolve) => {
      const socket = connect(Number(portal.url.port), portal.url.hostname, () => {
        socket.write(
          `PUT /api/feedback/${id}/video HTTP/1.1\r\nHost: ${new URL(BASE).host}\r\nContent-Type: video/mp4\r\n` +
            `Content-Length: ${10 * MB}\r\nCF-Connecting-IP: 172.16.1.1\r\n\r\n`,
        );
        socket.write(bytes, () => setTimeout(() => socket.destroy(), 300));
      });
      socket.on("close", () => resolve());
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(commentsOn(issue.id).length, 0);
    // The claim was freed, so sending it again works.
    assert.equal((await put(id, bytes)).status, 201);
    assert.equal(commentsOn(issue.id).length, 1);
  });

  test("needs a length", async () => {
    const { id } = await sent();
    const response = await raw(id, { "Transfer-Encoding": "chunked" }, (request) => request.end(recording(1024)));
    assert.equal(response.status, 411, response.text);
    assert.equal((await put(id, new Uint8Array())).status, 400);
  });

  test("checks the type and the first bytes, then accepts a good retry", async () => {
    const { id, issue } = await sent();
    for (const [bytes, type] of [
      [recording(1024), "application/octet-stream"],
      [recording(1024), "video/avi"],
      [randomBytes(1024), "video/mp4"],
      [recording(1024, "webm"), "video/mp4"],
      [recording(1024, "mp4"), "video/webm"],
      [Buffer.from("ftyp"), "video/mp4"],
    ] as const) {
      const response = await put(id, bytes, type);
      assert.equal(response.status, 415, type);
      assert.equal(typeof response.data.error, "string");
    }
    assert.equal(commentsOn(issue.id).length, 0);
    assert.equal((await put(id, recording(1024))).status, 201);
  });

  test("only takes videos for fresh feedback of the configured team", async () => {
    const bytes = recording(1024);
    const uploads = portal.mock.uploads.size;
    const ordinary = portal.mock.addIssue({ title: "Not feedback", labels: ["public"] });
    for (const id of [randomUUID(), ordinary.id, "nonsense"]) assert.equal((await put(id, bytes)).status, 404, id);

    const old = await sent();
    old.issue.createdAt = new Date(Date.now() - 61 * 60 * 1000).toISOString();
    assert.equal((await put(old.id, bytes)).status, 404);
    const moved = await sent();
    moved.issue.teamId = "team-other";
    assert.equal((await put(moved.id, bytes)).status, 404);
    const binned = await sent();
    binned.issue.archived = true;
    assert.equal((await put(binned.id, bytes)).status, 404);
    assert.equal(portal.mock.uploads.size, uploads);

    const recent = await sent();
    recent.issue.createdAt = new Date(Date.now() - 59 * 60 * 1000).toISOString();
    assert.equal((await put(recent.id, bytes)).status, 201);
  });

  test("answers a repeat without uploading again", async () => {
    const { id, issue } = await sent();
    const bytes = recording(256 * 1024);
    assert.equal((await put(id, bytes)).status, 201);
    const uploads = portal.mock.uploads.size;
    assert.equal((await put(id, bytes)).status, 201);
    assert.equal((await put(id.toUpperCase(), bytes)).status, 201);
    // Also if the claim were lost: Linear still has the comment.
    const store = await portal.stub("INSTALLATION", "portal");
    await store.fetch("https://installation/video-claim", {
      method: "POST",
      body: JSON.stringify({ issueId: issue.id, action: "release", holder: "nobody" }),
    });
    assert.equal((await put(id, bytes)).status, 201);
    assert.equal(portal.mock.uploads.size, uploads);
    assert.equal(commentsOn(issue.id).length, 1);
  });

  test("uploads once when requests arrive together", async () => {
    const { id, issue } = await sent();
    const bytes = recording(MB);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const uploading = new Promise<void>((resolve) => (started = resolve));
    portal.mock.onUpload = () => (started(), held);
    const uploads = portal.mock.uploads.size;

    const first = put(id, bytes);
    await uploading;
    const others = await Promise.all([put(id, bytes), put(id, bytes)]);
    assert.deepEqual(others.map((response) => response.status), [503, 503]);
    release();
    assert.equal((await first).status, 201);
    assert.equal(portal.mock.uploads.size, uploads + 1);

    const next = await sent();
    portal.mock.onUpload = null;
    const together = await Promise.all([put(next.id, bytes), put(next.id, bytes), put(next.id, bytes)]);
    assert.ok(together.some((response) => response.status === 201));
    assert.ok(together.every((response) => [201, 503].includes(response.status)));
    assert.equal(portal.mock.uploads.size, uploads + 2);
    assert.equal(commentsOn(issue.id).length, 1);
    assert.equal(commentsOn(next.issue.id).length, 1);
  });

  test("lets the sender retry after Linear fails", async () => {
    for (const operation of ["UploadTicket", "PUT upload", "VideoCommentCreate"]) {
      const { id, issue } = await sent();
      const bytes = recording(3 * MB);
      portal.mock.fail(operation);
      const failed = await put(id, bytes);
      assert.deepEqual([failed.status, failed.data], [503, { error: "Something went wrong. Try again shortly." }], operation);
      assert.equal(commentsOn(issue.id).length, 0);
      assert.equal((await put(id, bytes)).status, 201, `retry after ${operation}`);
      assert.equal(commentsOn(issue.id).length, 1);
    }
  });

  test("leaves the connection usable after answering early", async () => {
    const { id, issue } = await sent();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const bytes = recording(8 * MB);
    const send = (target: string, body: Uint8Array) =>
      raw(target, { "Content-Length": String(body.length) }, (request) => request.end(body), agent);
    try {
      // A first send, a repeat, an unknown id and a wrong file, over one socket.
      assert.equal((await send(id, bytes)).status, 201);
      assert.equal((await send(id, bytes)).status, 201);
      assert.equal((await send(randomUUID(), bytes)).status, 404);
      const other = await sent();
      assert.equal((await send(other.id, randomBytes(8 * MB))).status, 415);
      assert.equal((await send(other.id, bytes)).status, 201);
    } finally {
      agent.destroy();
    }
    assert.equal(commentsOn(issue.id).length, 1);
  });

  test("limits videos from one address more tightly than feedback", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await put(randomUUID(), recording(64), "video/mp4", "172.20.0.1")).status);
    assert.deepEqual(statuses, [404, 404, 404, 429]);
  });
});

describe("a lower video limit", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal({ ...memnoterVars(), MAX_VIDEO_MB: "1" });
    await portal.connect();
  });
  after(() => portal.stop());

  test("is enforced and named", async () => {
    const send = (size: number) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const request = httpRequest(
          new URL(`/api/feedback/${randomUUID()}/video`, portal.url),
          { method: "PUT", agent: false, headers: { "Content-Type": "video/mp4", "Content-Length": String(size) } },
          (response) => {
            let text = "";
            response.on("data", (chunk) => (text += chunk));
            response.on("end", () => resolve({ status: response.statusCode!, text }));
          },
        );
        request.on("error", reject);
        request.end(recording(size));
      });
    assert.equal((await send(MB)).status, 404, "one megabyte is within the limit");
    const over = await send(MB + 1);
    assert.equal(over.status, 413);
    assert.deepEqual(JSON.parse(over.text), { error: "The video must be 1 MB or smaller." });
  });
});

describe("video claims", () => {
  test("are exclusive while fresh and only the holder can free them", () => {
    const first = step(null, "claim", "a", 0);
    assert.equal(first.result, "claimed");
    assert.equal(step(first.next, "claim", "b", LEASE_MS - 1).result, "busy");
    assert.equal(step(first.next, "claim", "b", LEASE_MS).result, "claimed");
    assert.equal(step(first.next, "release", "b", 1).next, first.next);
    assert.equal(step(first.next, "release", "a", 1).next, null);
    const renewed = step(first.next, "renew", "a", 1000).next!;
    assert.equal(step(renewed, "claim", "b", LEASE_MS).result, "busy");
    const done = step(renewed, "finish", "a", 2000).next!;
    assert.equal(step(done, "claim", "b", 10 * LEASE_MS).result, "done");
    assert.equal(step(done, "release", "a", 3000).next, done);
  });
});
