import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { startPortal, type Portal } from "./support/portal.ts";
import { APP_USER } from "../scripts/mock-linear.ts";

describe("names on the board", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());

  const published = (title: string) => portal.mock.addIssue({ title, stateType: "backlog", labels: ["public"] });
  const customerFor = (issueId: string) =>
    portal.mock.customers.find((customer) => customer.id === portal.mock.needs.findLast((need) => need.issueId === issueId)!.customerId)!;
  const threadOn = (issueId: string) =>
    portal.mock.comments.find((comment) => comment.issueId === issueId && !comment.parentId && comment.userId === APP_USER)!;

  /** Older clients can still supply a name with the code. */
  async function signIn(email: string, name?: string) {
    const person = portal.visitor();
    assert.equal((await person.call("/api/auth/start", "POST", { email })).status, 200);
    const code = /code is (\d{6})/.exec(portal.mail.at(-1)!.text)![1];
    const verify = (given = name) => person.call("/api/auth/verify", "POST", { email, code, name: given });
    const vote = (id: string, body: object = {}) => person.call(`/api/items/${id}/vote`, "PUT", body);
    return { ...person, verify, vote };
  }
  async function signedIn(email: string, name?: string) {
    const person = await signIn(email, name);
    assert.equal((await person.verify()).status, 200);
    return person;
  }

  /** What the page tells the browser about whoever is looking. */
  async function pageData(person: ReturnType<Portal["visitor"]>) {
    const raw = await (await person.request("/__data.json")).text();
    const { data } = JSON.parse(raw).nodes.at(-1);
    return { raw, askName: data[data[0].askName] as boolean };
  }

  const open = (cookie: string) => {
    const [iv, sealed, tag] = cookie.split(".").map((part) => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(portal.vars.COOKIE_ENCRYPTION_KEY, "base64"), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(sealed), decipher.final()]).toString());
  };
  function seal(value: object) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(portal.vars.COOKIE_ENCRYPTION_KEY, "base64"), iv);
    const sealed = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return [iv, sealed, cipher.getAuthTag()].map((part) => part.toString("base64url")).join(".");
  }

  test("a name given at sign-in reaches the customer, the thread and the greeting", async () => {
    const issue = published("Dark mode");
    const anna = await signIn("anna@example.com", "  Anna Berg  ");
    // A name that will not do is refused without using up the code.
    for (const bad of ["x".repeat(81), "Anna\nBerg", 7]) {
      assert.equal((await anna.verify(bad as string)).status, 400);
    }
    assert.equal((await anna.verify()).status, 200);
    assert.equal(open(anna.cookies.get("user")!).name, "Anna Berg");
    assert.equal((await pageData(anna)).askName, false);

    assert.equal((await anna.vote(issue.id, { reason: "Night study" })).status, 200);
    assert.equal(customerFor(issue.id).name, "Anna Berg");
    const thread = threadOn(issue.id);
    assert.match(thread.body, /\n\nName: `Anna Berg`$/);

    const reply = portal.mock.addComment({ issueId: issue.id, parentId: thread.id, body: "It is coming." });
    assert.equal(await portal.deliver(reply), 200);
    for (let i = 0; i < 300 && !reply.reactions.length; i++) await sleep(10);
    assert.match(portal.mail.at(-1)!.text, /^Hi Anna,\n\nIt is coming\./);

    assert.equal((await anna.call("/api/requests", "POST", { title: "Export to PDF", reason: "" })).status, 201);
    assert.match(threadOn(portal.mock.issues.at(-1)!.id).body, /Name: `Anna Berg`$/);
  });

  test("someone already signed in gives it with their next vote or request, once", async () => {
    const [first, second, third] = [published("Sync"), published("Anki import"), published("Audio cards")];
    const ben = await signedIn("ben@example.com");
    assert.equal((await ben.vote(first.id, { reason: "Two laptops" })).status, 200);
    assert.equal((await ben.vote(second.id)).status, 200);
    assert.equal(customerFor(first.id).name, "ben@example.com");
    assert.ok(!threadOn(first.id).body.includes("Name:"));
    assert.equal((await pageData(ben)).askName, false, "the optional prompt is only shown at sign-in");
    const until = open(ben.cookies.get("user")!).exp;

    assert.equal((await ben.vote(third.id, { reason: "French", name: "x".repeat(81) })).status, 400);
    assert.equal((await ben.call("/api/requests", "POST", { title: "", name: "Ben Ode" })).status, 400);
    assert.equal(open(ben.cookies.get("user")!).name, "", "nothing is kept from a change that failed");

    assert.equal((await ben.vote(third.id, { reason: "French", name: "Ben Ode" })).status, 200);
    assert.equal(customerFor(first.id).name, "Ben Ode");
    for (const issue of [first, third]) assert.match(threadOn(issue.id).body, /Name: `Ben Ode`$/);
    assert.match(threadOn(first.id).body, /Two laptops/, "the thread keeps what it said");
    const kept = open(ben.cookies.get("user")!);
    assert.deepEqual([kept.name, kept.exp], ["Ben Ode", until], "the session ends when it did before");
    assert.equal((await pageData(ben)).askName, false);

    // Once known it is not replaced by whatever a later change says.
    assert.equal((await ben.vote(third.id, { reason: "German", name: "Someone Else" })).status, 200);
    assert.equal(open(ben.cookies.get("user")!).name, "Ben Ode");
    assert.match(threadOn(third.id).body, /German[\s\S]*Name: `Ben Ode`$/);

    const carol = await signedIn("carol@example.com");
    const sent = await carol.call("/api/requests", "POST", { title: "Cloze shortcut", reason: "Faster", name: "Carol" });
    assert.equal(sent.status, 201);
    const request = portal.mock.issues.at(-1)!;
    assert.equal(customerFor(request.id).name, "Carol");
    assert.match(threadOn(request.id).body, /Name: `Carol`$/);
  });

  test("a cookie from before names still signs them in", async () => {
    const issue = published("Printable export");
    const person = portal.visitor();
    person.cookies.set("user", seal({ kind: "email", email: "old@example.com", exp: Date.now() + 60_000 }));
    assert.equal((await pageData(person)).askName, true);
    assert.equal((await person.call(`/api/items/${issue.id}/vote`, "PUT", {})).status, 200);
    assert.equal(customerFor(issue.id).name, "old@example.com");
  });

  test("signing in with a name fills in what was there, and keeps a name the team typed", async () => {
    const [mine, theirs] = [published("Draw on PDFs"), published("PDF dark mode")];
    // Sessions from before, so that each address signs in only once here.
    const earlier = async (email: string, issueId: string, body: object = {}) => {
      const person = portal.visitor();
      person.cookies.set("user", seal({ kind: "email", email, exp: Date.now() + 60_000 }));
      assert.equal((await person.call(`/api/items/${issueId}/vote`, "PUT", body)).status, 200);
    };
    await earlier("dee@example.com", mine.id, { reason: "Margins" });
    await earlier("fay@example.com", theirs.id);
    customerFor(theirs.id).name = "Fay at Acme";

    await signedIn("dee@example.com", "Dee");
    assert.equal(customerFor(mine.id).name, "Dee");
    assert.match(threadOn(mine.id).body, /Margins[\s\S]*Name: `Dee`$/);

    await signedIn("fay@example.com", "Fay Ng");
    assert.equal(customerFor(theirs.id).name, "Fay at Acme");
  });

  test("a name is never shown on the board or to anyone else", async () => {
    const issue = published("Hidden names");
    const gil = await signedIn("gil@example.com", "Gilbert Quux");
    assert.equal((await gil.vote(issue.id, { reason: "Mine" })).status, 200);
    await portal.expireBoard();
    const other = await signedIn("hana@example.com");
    for (const person of [portal.visitor(), other, gil]) {
      const board = await (await person.request("/api/board")).text();
      const page = await (await person.request("/")).text();
      for (const seen of [board, page, (await pageData(person)).raw]) assert.ok(!seen.includes("Gilbert"), seen.slice(0, 200));
    }
  });
});
