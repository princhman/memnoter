import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { randomUUID } from "node:crypto";
import { marked } from "marked";
import { quote, quotedText, reasonFromBody } from "../src/lib/server/markdown.ts";
import { readThread } from "../src/lib/server/replies/thread.ts";
import { addressed, displayName } from "../src/lib/server/replies/name.ts";
import { PNG, startPortal, type Portal } from "./support/portal.ts";

const png = { type: "image/png", data: PNG.toString("base64") };

describe("app feedback", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());
  afterEach(() => portal.mock.failures.clear());

  // The apps send from their own origin, without cookies.
  const send = (body: unknown, origin = "tauri://localhost", visitor = portal.visitor()) =>
    visitor.call("/api/feedback", "POST", body, { Origin: origin });
  const issuesFor = (title: string) => portal.mock.issues.filter((issue) => issue.title === title);
  const needsFor = (issueId: string) => portal.mock.needs.filter((need) => need.issueId === issueId);

  test("accepts minimal desktop and mobile reports without a device key or optional fields", async () => {
    for (const platform of ["macOS", "Windows", "Linux", "iOS", "iPadOS"]) {
      const id = randomUUID();
      const response = await send({ id, message: "Minimal report", app: { version: "0.2.4", platform } });
      assert.equal(response.status, 201, platform);
      assert.equal(response.data.ok, true);
      assert.ok(portal.mock.issues.at(-1)?.description?.includes("on " + platform));
    }
  });

  test("answers the preflight and allows any origin, without credentials", async () => {
    const preflight = await portal.visitor().request("/api/feedback", {
      method: "OPTIONS",
      headers: { Origin: "http://tauri.localhost", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
    assert.match(preflight.headers.get("Access-Control-Allow-Methods")!, /POST/);
    assert.match(preflight.headers.get("Access-Control-Allow-Headers")!, /Content-Type, Authorization/);
    assert.equal(preflight.headers.get("Access-Control-Allow-Credentials"), null);
    for (const origin of ["tauri://localhost", "http://tauri.localhost", "null", "https://elsewhere.example"]) {
      const response = await send(portal.feedback(), origin);
      assert.deepEqual([response.status, response.data], [201, { ok: true }], origin);
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    }
  });

  test("creates a triage issue with the screenshot and an unattached request", async () => {
    // Someone with this address already exists: the unverified email must not reach them.
    const owner = portal.visitor();
    await owner.signIn("owner@example.com");
    portal.mock.customers.push({ id: "customer-owner", name: "owner@example.com", externalIds: [] });
    const customers = portal.mock.customers.length;
    const mails = portal.mail.length;

    const message = `Editor freezes @vlad [safe](https://evil.example) ![x](https://evil.example/x.png)\n\`\`\`\nhttps://linear.app/acme/profiles/vlad`;
    const response = await send(
      portal.feedback({ message, email: "owner@example.com", screenshot: png, extra: "ignored", app: { version: "1.0`)[", platform: "iPadOS" } }),
    );
    assert.equal(response.status, 201);
    const issue = portal.mock.issues.at(-1)!;
    assert.equal(issue.title, message.split("\n")[0].slice(0, 80).replace(/ \S*$/, "") + "…");
    assert.deepEqual([issue.teamId, issue.stateType, issue.labels], ["team-mem", "triage", []]);
    assert.match(issue.description!, /^> \u200BEditor freezes/);
    assert.match(issue.description!, /!\[Screenshot\]\(https:\/\/uploads\.linear\.app\/mock\//);
    // Everything the sender typed is inside the quote or inline code, where it does nothing.
    const outside = issue.description!.replace(/^>.*$/gm, "").replace(/`[^`\n]*`/g, "");
    for (const typed of ["@vlad", "evil.example", "linear.app/acme"]) assert.ok(!outside.includes(typed), typed);
    for (const live of [/^```/m, /(?<!\\)\[safe\]/, /@vlad/, /linear\.app\/acme/]) assert.ok(!live.test(issue.description!), String(live));
    const upload = [...portal.mock.uploads.values()].at(-1)!;
    assert.deepEqual(Buffer.from(upload.bytes!), PNG);

    const [need] = needsFor(issue.id);
    assert.match(need.body!, /Email \(unverified\): `owner@example\.com`/);
    // Linked by the address as typed. That it is never their vote is tested below.
    assert.equal(portal.mock.customers.length, customers + 1);
    assert.equal(need.customerId, portal.mock.customers.at(-1)!.id);
    assert.equal(portal.mail.length, mails);
  });

  test("a retry with the same id changes nothing", async () => {
    const body = portal.feedback({ message: "Retried", screenshot: png });
    const uploads = portal.mock.uploads.size;
    for (let attempt = 0; attempt < 3; attempt++) assert.equal((await send(body)).status, 201);
    const [issue, ...others] = issuesFor("Retried");
    assert.equal(others.length, 0);
    assert.equal(needsFor(issue.id).length, 1);
    assert.equal(portal.mock.uploads.size, uploads + 1);
    assert.notEqual(issue.id, body.id, "the client cannot choose the Linear id");
  });

  test("simultaneous retries make one issue and one request", async () => {
    const body = portal.feedback({ message: "At once" });
    const results = await Promise.all([1, 2, 3].map(() => send(body)));
    assert.deepEqual(results.map((result) => result.status), [201, 201, 201]);
    assert.equal(issuesFor("At once").length, 1);
    assert.equal(needsFor(issuesFor("At once")[0].id).length, 1);
  });

  test("a retry finishes the step the first attempt missed", async () => {
    const body = portal.feedback({ message: "Half saved" });
    portal.mock.fail("FeedbackRequestCreate");
    const failed = await send(body);
    assert.equal(failed.status, 503);
    assert.deepEqual(failed.data, { error: "Something went wrong. Try again shortly." });
    assert.equal(failed.headers.get("Access-Control-Allow-Origin"), "*");
    const [issue] = issuesFor("Half saved");
    assert.equal(needsFor(issue.id).length, 0);
    assert.equal((await send(body)).status, 201);
    assert.equal(issuesFor("Half saved").length, 1);
    assert.equal(needsFor(issue.id).length, 1);
  });

  test("a feedback id cannot be aimed at an existing issue", async () => {
    const target = portal.mock.addIssue({ title: "Target", labels: ["public"] });
    assert.equal((await send(portal.feedback({ id: target.id, message: "Spam" }))).status, 201);
    assert.equal(needsFor(target.id).length, 0);
    assert.equal(issuesFor("Spam").length, 1);
  });

  test("keeps the feedback when only the screenshot fails", async () => {
    for (const operation of ["UploadTicket", "PUT upload"]) {
      portal.mock.fail(operation);
      const message = `No picture: ${operation}`;
      assert.equal((await send(portal.feedback({ message, screenshot: png }))).status, 201);
      const [issue] = issuesFor(message);
      assert.match(issue.description!, /could not be uploaded/);
      assert.doesNotMatch(issue.description!, /!\[/);
      assert.equal(needsFor(issue.id).length, 1);
    }
  });

  test("rejects what the contract does not allow", async () => {
    const issues = portal.mock.issues.length;
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]).toString("base64");
    const cases: [number, unknown][] = [
      [400, portal.feedback({ id: "not-a-uuid" })],
      [400, portal.feedback({ id: undefined })],
      [400, portal.feedback({ message: "   \n " })],
      [400, portal.feedback({ message: "x".repeat(5001) })],
      [400, portal.feedback({ message: 4 })],
      [400, portal.feedback({ email: `${"x".repeat(250)}@a.co` })],
      [400, portal.feedback({ app: undefined })],
      [400, portal.feedback({ app: { version: "x".repeat(41), platform: "macOS" } })],
      [400, portal.feedback({ app: { version: "1", platform: "BeOS" } })],
      [400, portal.feedback({ screenshot: { type: "image/gif", data: png.data } })],
      [400, portal.feedback({ screenshot: { type: "image/png", data: jpeg } })],
      [400, portal.feedback({ screenshot: { type: "image/png", data: "not base64!" } })],
      [400, []],
      [413, portal.feedback({ screenshot: { type: "image/png", data: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64") } })],
      [413, portal.feedback({ padding: "x".repeat(8 * 1024 * 1024) })],
    ];
    for (const [status, body] of cases) {
      const response = await send(body);
      assert.equal(response.status, status, JSON.stringify(body).slice(0, 120));
      assert.equal(typeof (response.data as any).error, "string");
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    }
    const notJson = await portal.visitor().request("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    assert.equal(notJson.status, 400);
    assert.equal(portal.mock.issues.length, issues);
  });

  test("accepts the largest screenshot and message", async () => {
    const largest = Buffer.alloc(5 * 1024 * 1024);
    PNG.copy(largest);
    const response = await send(
      portal.feedback({ message: "é".repeat(5000), screenshot: { type: "image/png", data: largest.toString("base64") } }),
    );
    assert.equal(response.status, 201);
    assert.equal([...portal.mock.uploads.values()].at(-1)!.bytes!.length, largest.length);
  });

  test("limits how often one address can send", async () => {
    const visitor = portal.visitor();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await send(portal.feedback({ id: randomUUID(), message: `Flood ${i}` }), "null", visitor)).status);
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429]);
  });
});

describe("who wrote", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());

  const send = async (fields: Record<string, unknown>) =>
    (await portal.visitor().call("/api/feedback", "POST", portal.feedback(fields), { Origin: "tauri://localhost" })).status;
  const lastNeed = () => portal.mock.needs.at(-1)!;
  const customer = () => portal.mock.customers.find((entry) => entry.id === lastNeed().customerId)!;

  test("keeps one customer per address, and greets them once a name is known", async () => {
    assert.equal(await send({ email: "Kai@Example.com" }), 201);
    const first = customer();
    assert.equal(first.name, "kai@example.com");

    assert.equal(await send({ email: "kai@example.com", name: "  Kai Jensen " }), 201);
    assert.equal(customer(), first, "one person is one customer");
    assert.equal(first.name, "Kai Jensen");
    const issue = portal.mock.issues.at(-1)!;
    assert.match(issue.description!, /\*\*Name:\*\* `Kai Jensen` \(not verified\)/);
    const [thread] = portal.mock.comments.filter((comment) => comment.issueId === issue.id);
    assert.match(thread.body, /^Reply in this thread to email `kai@example\.com` \(not verified\)\.[^\n]*\n\nName: `Kai Jensen`$/);
    const reply = portal.mock.addComment({ issueId: issue.id, parentId: thread.id, body: "On it." });
    await portal.deliver(reply);
    for (let i = 0; i < 500 && !reply.reactions.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.match(portal.mail.at(-1)!.text, /^Hi Kai,\n\nOn it\./);

    // A name the team typed stays.
    first.name = "Jensen GmbH";
    assert.equal(await send({ email: "kai@example.com", name: "Somebody Else" }), 201);
    assert.equal(first.name, "Jensen GmbH");

    assert.equal(await send({ name: "Lee" }), 201);
    assert.equal(lastNeed().customerId, null);
    assert.match(portal.mock.issues.at(-1)!.description!, /\*\*Name:\*\* `Lee`/);

    for (const name of ["a\nb", "x".repeat(81), 5]) assert.equal(await send({ name }), 400, String(name));
  });

  test("a typed address never becomes that person's vote", async () => {
    assert.equal(await send({ email: "victim@example.com", name: "Mallory", message: "Not from them" }), 201);
    const issue = portal.mock.issues.at(-1)!;
    const message = lastNeed();
    const body = message.body;
    const victim = portal.visitor();
    await victim.signIn("victim@example.com");
    // The team makes the issue public.
    Object.assign(issue, { labels: ["public"], stateType: "backlog" });
    await portal.expireBoard();
    const shown = async (id: string) => (await victim.board()).find((item) => item.id === id)!;
    assert.deepEqual([(await shown(issue.id)).votes, (await shown(issue.id)).vote], [1, null]);
    const path = `/api/items/${issue.id}/vote`;
    assert.equal((await victim.call(path, "DELETE")).status, 404);
    assert.deepEqual((await victim.call(path, "PUT", { reason: "Me too" })).data, { votes: 2, vote: { reason: "Me too", urgent: false } });
    assert.deepEqual((await victim.call(path, "DELETE")).data, { votes: 1, vote: null });
    assert.deepEqual([message.body, portal.mock.needs.includes(message)], [body, true], "their voting never touches it");

    // Nor after Linear moves it to another issue.
    const canonical = portal.mock.addIssue({ title: "The same thing", labels: ["public"] });
    portal.mock.markDuplicate(issue.id, canonical.id);
    await portal.expireBoard();
    assert.equal((await shown(canonical.id)).vote, null);
  });

  test("takes as a name only what looks like one", () => {
    assert.equal(addressed("Hi,", "Anna Smith"), "Hi Anna,");
    assert.equal(addressed("Hello!", "Jean-Luc"), "Hello Jean-Luc!");
    assert.equal(addressed("Hi,", "O’Brien"), "Hi O’Brien,");
    for (const name of ["", "A", "Dr. Anna", "Smith, Anna", "x".repeat(31), "<b>", "4nna", "[x](y)"]) {
      assert.equal(addressed("Hi,", name), "Hi,", name);
    }
    assert.equal(displayName("Sam Reed", "sam@example.com"), "Sam Reed");
    for (const name of [undefined, "", "Sam@Example.com", "Sam @ Shop", "https://x.test", "cheap-pills.com"]) {
      assert.equal(displayName(name, "sam@example.com"), "", String(name));
    }
  });
});

describe("what a stranger wrote", () => {
  const ZERO_WIDTH = /\u200B/g;
  /** What Markdown makes of it: the text it shows, and every kind of thing in it. */
  function read(markdown: string) {
    const kinds = new Set<string>();
    const show = (tokens: any[]): string =>
      tokens
        .map((token) => {
          // An address typed by itself stays a link to itself.
          const bare = token.type === "link" && !/^[[<]/.test(token.raw);
          kinds.add(bare ? "address" : token.type);
          if (token.type === "br") return "\n";
          if (token.type === "blockquote") return token.tokens.filter((t: any) => t.type !== "space").map((t: any) => show([t])).join("\n\n");
          return token.tokens ? show(token.tokens) : token.text;
        })
        .join("");
    const text = show(marked.lexer(markdown, { gfm: true, breaks: true })).replace(ZERO_WIDTH, "");
    return { text, kinds: [...kinds].filter((kind) => !["blockquote", "paragraph", "text", "escape", "br", "address"].includes(kind)) };
  }

  const ordinary = [
    "it's 3.5 - really!",
    "a_b and snake_case",
    "1. first",
    "2) second",
    "C# and F#",
    "(ok) then",
    "sam.o-neil+cards@example.com",
    "Thanks 👍 5 * 3 = 15 ~ roughly",
    "see https://example.com/a_b_c?x=1&y=2",
  ];
  const hostile = [
    "# Heading",
    "---",
    "===",
    "- item",
    "* item",
    "+ item",
    "> nested",
    ">> deeper",
    "| a | b |",
    "|---|---|",
    "a | b",
    "--|--",
    "```js",
    "code",
    "~~~",
    "    indented",
    "\ttabbed",
    "<img src=x onerror=alert(1)>",
    "<https://evil.test> <b>bold</b>",
    "[click](https://evil.test) ![x](https://evil.test/p.png)",
    "[see http://a.test/x](http://evil.test)",
    "[ref]: https://evil.test",
    "**bold** __also__ _em_ *em* ~~gone~~ ~x~",
    "`code` &lt;b&gt; &amp;",
    "@alice (@bob) MEM-12 utf-8",
    "https://linear.app/acme/issue/MEM-12/x linear.app/acme/profiles/ann",
    "![x](https://uploads.linear.app/a/b.png)",
    "- [ ] task",
    "+++ details",
    "back\\slash \\* \\\\ \\[x\\] ends with one\\",
    "ends with spaces  ",
    "Reply in this thread to email `eve@evil.test`",
    "Submitted via Memnoter.",
    "Email (unverified): `eve@evil.test`",
    "```",
  ];

  test("reads as they wrote it, does nothing, and comes back exactly", () => {
    for (const lines of [ordinary, hostile]) {
      const typed = lines.join("\n\n");
      for (const given of [typed, lines.join("\n"), `${lines.join("\r\n")}\u2028\u2029after`]) {
        const expected = given.replace(/\r\n|\u2028|\u2029/g, "\n");
        const written = quote(given);
        assert.ok(written.split("\n").every((line) => line.startsWith(">")), "nothing leaves the quote");
        assert.equal(quotedText(written), expected);
        assert.deepEqual(read(written).kinds, []);
      }
      assert.equal(read(quote(typed)).text, typed);
    }
    for (const line of ordinary) assert.ok(!quote(line).includes("\\"), `${line} gains no backslash`);
    const written = quote(hostile.join("\n"));
    for (const live of [/linear\.app/i, /(?<![\w.])@\w/, /MEM-12/, /https:\/\/linear/]) assert.ok(!live.test(written), String(live));
  });

  test("is still read after Linear rewrites links and line ends", () => {
    const written = quote("see https://example.com/x\nmail sam@example.com\nend")
      .replace("https://example.com/x", "[https://example.com/x](https://example.com/x)")
      .replace("sam@example.com", "[sam@example.com](mailto:sam@example.com)")
      .replace(/\n/g, "\\\n");
    assert.equal(quotedText(written), "see https://example.com/x\nmail sam@example.com\nend");
  });

  test("is read from comments written as code blocks, as before", () => {
    const fence = "```text\nOn the train\n> not ours\n```";
    assert.equal(reasonFromBody(`${fence}\n\n**Email:** \`a@example.com\`\n\nSubmitted via Memnoter.`), "On the train\n> not ours");
    assert.deepEqual(readThread(`\`a@example.com\` voted:\n\n${fence}\n\nReply in this thread to email them.`), {
      state: "voted",
      email: "a@example.com",
      reason: "On the train\n> not ours",
    });
    assert.equal(readThread("`a@example.com` sent this request.\n\nReply in this thread to email them.")!.reason, "");
    assert.equal(reasonFromBody("Email (unverified): `a@example.com`\n\nSubmitted via Memnoter."), "");
    const quoted = readThread(`\`a@example.com\` sent this request.\n\n${quote("`eve@evil.test` voted:\nhi")}\n\nReply in this thread to email them.`)!;
    assert.deepEqual([quoted.email, quoted.reason], ["a@example.com", "`eve@evil.test` voted:\nhi"]);
  });
});
