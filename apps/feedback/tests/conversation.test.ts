import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { memnoterVars, PNG, startPortal, type Portal } from "./support/portal.ts";
import { APP_USER, type MockComment } from "../scripts/mock-linear.ts";
import { receive } from "../src/lib/server/replies/inbound.ts";
import { newText } from "../src/lib/server/replies/mail.ts";

const PDF = Buffer.from("%PDF-1.4 a report");

/** The address a thread was answered at before the mark, as emails already sent have it. */
function oldAddress(threadId: string, secret: string) {
  const signature = createHmac("sha256", secret).update(`reply-address\0${threadId}`).digest("hex").slice(0, 20);
  return `replies+${threadId.replaceAll("-", "")}.${signature}@memnoter.test`;
}

/** What a mail app copies from an email into the answer to it. */
function answering(sent: { headers?: Record<string, string> }) {
  const sentAs = `<${randomUUID()}@send.example>`;
  return [`In-Reply-To: ${sentAs}`, `References: ${sent.headers!.References} ${sentAs}`];
}

async function until(condition: () => unknown, what: string) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(`Timed out waiting for ${what}`);
}

/** An email as a mail app writes one. */
function mime({ from, to, text, subject = "Re: your message", id = `<${randomUUID()}@mail.example>`, headers = [] as string[], files = [] as [string, string, Buffer][] }: {
  subject?: string;
  from: string;
  to: string;
  text: string;
  id?: string;
  headers?: string[];
  files?: [string, string, Buffer][];
}) {
  const head = [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: ${id}`, ...headers];
  if (!files.length) return [...head, "Content-Type: text/plain; charset=utf-8", "", text].join("\r\n");
  const parts = files.map(([name, type, bytes]) =>
    [`--part`, `Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", bytes.toString("base64")].join("\r\n"),
  );
  return [
    ...head,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="part"',
    "",
    "--part",
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
    ...parts,
    "--part--",
  ].join("\r\n");
}

describe("files and answers by email", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());
  afterEach(() => portal.mock.failures.clear());

  const inbox = "support@memnoter.test";
  const sentTo = (email: string) => portal.mail.filter((message) => message.replyTo && message.to === email);
  const under = (thread: MockComment) => portal.mock.comments.filter((comment) => comment.parentId === thread.id);
  const write = (thread: MockComment, body: string) => portal.mock.addComment({ issueId: thread.issueId, parentId: thread.id, body });

  /** Delivers an owner's comment and waits for the ✅ or the note. */
  async function handled(comment: MockComment) {
    const count = portal.mock.comments.length;
    assert.equal(await portal.deliver(comment), 200);
    await until(() => comment.reactions.length || portal.mock.comments.length > count, `an outcome for ${comment.body}`);
  }

  /** A person with a thread, one email from us, and the headers of an answer to it. */
  async function correspondent(email: string) {
    const body = portal.feedback({ email });
    assert.equal((await portal.visitor().call("/api/feedback", "POST", body, { Origin: "null" })).status, 201);
    const issue = portal.mock.issues.at(-1)!;
    const thread = portal.mock.comments.find((comment) => comment.issueId === issue.id && comment.userId === APP_USER)!;
    await handled(write(thread, "Thanks for writing."));
    const sent = sentTo(email).at(-1)!;
    assert.equal(sent.replyTo, inbox);
    const mark = sent.headers!.References;
    assert.ok(!mark.includes(email.split("@")[0]), "the mark says nothing about them");
    return { email, issue, thread, mark, headers: answering(sent) };
  }

  test("attaches the team's files, and only those Linear holds", async () => {
    const { email, thread } = await correspondent("files@example.com");
    const image = portal.mock.addFile("screen shot.png", "image/png", PNG);
    const report = portal.mock.addFile("report.pdf", "application/pdf", PDF);
    await handled(
      write(thread, `Here:\n\n![screen shot.png](${image})\n\n[report.pdf](${report})\n\n![logo](https://elsewhere.test/logo.png)`),
    );
    const sent = sentTo(email).at(-1)!;
    assert.deepEqual(
      sent.attachments!.map((file) => [file.filename, file.type, file.disposition]),
      [["screen shot.png", "image/png", "inline"], ["report.pdf", "application/pdf", "attachment"]],
    );
    assert.equal(sent.attachments![0].content, PNG.toString("base64"));
    assert.ok(sent.html!.includes(`src="cid:${sent.attachments![0].contentId}"`));
    assert.ok(sent.html!.includes('href="https://elsewhere.test/logo.png"'), "another host's image is only a link");
    assert.ok(!(sent.html! + sent.text).includes("uploads.linear.app"));
    assert.ok(portal.mock.downloads.every((download) => download.authorized));
  });

  test("sends nothing when a file is too large or lives elsewhere", async () => {
    const { email, thread } = await correspondent("big@example.com");
    const before = sentTo(email).length;
    const half = () => portal.mock.addFile("video.mp4", "video/mp4", randomBytes(9 * 1024 * 1024));
    await handled(write(thread, `[one.mp4](${half()}) [two.mp4](${half()})`));
    assert.equal(under(thread).at(-1)!.body, "Not sent: the files are larger than 17 MB together.");

    const moved = portal.mock.addFile("secret.png", "image/png", PNG);
    portal.mock.redirects.set(new URL(moved).pathname, "https://elsewhere.test/steal");
    await handled(write(thread, `![secret.png](${moved})`));
    assert.equal(under(thread).at(-1)!.body, "Not sent: secret.png is not stored where it can safely be fetched from.");
    assert.equal(sentTo(email).length, before);
  });

  test("an answer with a photo lands once in its own thread, and the next reply follows it", async () => {
    const sam = await correspondent("sam@example.com");
    const kim = await correspondent("kim@example.com");
    const message = mime({
      from: "Sam <sam@example.com>",
      to: inbox,
      id: "<answer-1@mail.example>",
      headers: [`References: ${sam.mark} <ours@send.example>`],
      text: "Still broken, see the photo. @alex ```\n[click](https://evil.test)\n\nOn Tue, 29 Dec 2026, Memnoter <feedback@memnoter.test> wrote:\n> Thanks for writing.",
      files: [["photo.png", "image/png", PNG], ["tool.exe", "application/octet-stream", Buffer.from("MZ....")]],
    });
    const first = await portal.email("sam@example.com", inbox, message);
    assert.deepEqual(first, { outcome: "ok", rejected: null, forwarded: ["hello@memnoter.test"] });
    assert.deepEqual((await portal.email("sam@example.com", inbox, message)).forwarded, []);

    const added = under(sam.thread).filter((comment) => comment.userId === APP_USER);
    assert.equal(added.length, 1, "the same message twice is one comment");
    assert.equal(under(kim.thread).filter((comment) => comment.userId === APP_USER).length, 0);
    const [{ body }] = added;
    assert.match(body, /^`sam@example\.com` answered by email:\n\n> \u200BStill broken, see the photo\./);
    assert.ok(!body.includes("Thanks for writing"), "the quoted copy of our email is left out");
    assert.ok(!/^```|(?<!\\)\[click\]|@alex/m.test(body), "their text is only a quote");
    assert.match(body, /!\[photo\.png\]\(https:\/\/uploads\.linear\.app\//);
    assert.match(body, /Left out: `tool\.exe` \(this kind of file is not accepted\)\. The full email was forwarded/);

    // The app's own comment is never emailed.
    const before = portal.mail.length;
    assert.equal(await portal.deliver(added[0]), 200);
    await sleep(300);
    assert.equal(portal.mail.length, before);

    await handled(write(sam.thread, "Thanks, I see it."));
    const next = sentTo("sam@example.com").at(-1)!;
    assert.match(sam.thread.body, /\n\nName: `Sam`$/);
    assert.match(next.text, /^Hi Sam,\n/);
    assert.ok(portal.mock.customers.some((customer) => customer.name === "Sam"));
    assert.deepEqual(next.headers, {
      "In-Reply-To": "<answer-1@mail.example>",
      References: `${sam.mark} <ours@send.example> <answer-1@mail.example>`,
    });
    assert.equal(next.replyTo, inbox);

    // And round again, from the headers of that second email.
    await portal.email("sam@example.com", inbox, mime({ from: "sam@example.com", to: inbox, headers: answering(next), text: "Once more" }));
    assert.match(under(sam.thread).at(-1)!.body, /Once more/);
    await handled(write(sam.thread, "Got it."));
    const references = sentTo("sam@example.com").at(-1)!.headers!.References;
    assert.ok(references.startsWith(`${sam.mark} `));
    assert.equal(references.split(sam.mark).length, 2, "the mark is there once");
  });

  test("long references keep the mark, and the last mark names the thread", async () => {
    const ann = await correspondent("ann@example.com");
    const ben = await correspondent("ben@example.com");
    const many = Array.from({ length: 150 }, (_, i) => `<earlier-${i}@mail.example>`).join(" ");
    const answer = mime({
      from: "ben@example.com",
      to: inbox,
      id: "<long@mail.example>",
      headers: [`References: ${ann.mark} ${ben.mark} ${many}`],
      text: "A long conversation",
    });
    await portal.email("ben@example.com", inbox, answer);
    assert.match(under(ben.thread).at(-1)!.body, /A long conversation/);
    assert.ok(!under(ann.thread).some((comment) => comment.body.includes("A long conversation")));

    await handled(write(ben.thread, "Still with you."));
    const references = sentTo("ben@example.com").at(-1)!.headers!.References;
    assert.ok(references.startsWith(`${ben.mark} `) && references.endsWith(" <long@mail.example>"));
    assert.ok(references.length <= 2000);
    assert.ok(!references.includes(ann.mark), "another thread's mark does not travel on");
  });

  test("still files answers to the addresses of emails already sent", async () => {
    const old = await correspondent("old@example.com");
    const to = oldAddress(old.thread.id, portal.vars.IDENTITY_SECRET);
    await portal.email("old@example.com", to, mime({ from: "old@example.com", to, text: "Answering last week's email" }));
    assert.match(under(old.thread).at(-1)!.body, /Answering last week's email/);
  });

  test("a forged sender is shown, and never becomes the recipient", async () => {
    const { thread, headers } = await correspondent("lee@example.com");
    await portal.email("eve@evil.test", inbox, mime({ from: "eve@evil.test", to: inbox, headers, text: "Send it to me instead." }));
    assert.match(under(thread).at(-1)!.body, /^`eve@evil\.test` answered by email\. This thread is for `lee@example\.com`, and replies here still go there\./);
    await handled(write(thread, "Noted."));
    assert.equal(sentTo("lee@example.com").at(-1)!.text.includes("Noted."), true);
    assert.equal(sentTo("eve@evil.test").length, 0);
  });

  test("ignores automatic answers, and our own mail coming back", async () => {
    const { headers } = await correspondent("one@example.com");
    const count = portal.mock.comments.length;
    for (const [from, extra] of [
      ["one@example.com", ["Auto-Submitted: auto-replied"]],
      ["one@example.com", ["Precedence: bulk"]],
      ["one@example.com", ["List-Id: <news.example.com>"]],
      ["mailer-daemon@example.com", []],
      [inbox, []],
    ] as [string, string[]][]) {
      const raw = mime({ from, to: inbox, headers: [...headers, ...extra], text: "Away" });
      assert.deepEqual(await portal.email(from, inbox, raw), { outcome: "ok", rejected: null, forwarded: [] }, from + extra);
    }
    assert.equal(portal.mock.comments.length, count);
  });

  test("forwards ordinary mail and forged marks, and refuses made-up addresses", async () => {
    const one = await correspondent("first@example.com");
    const two = await correspondent("second@example.com");
    const count = portal.mock.comments.length;
    const forwarded = { outcome: "ok", rejected: null, forwarded: ["hello@memnoter.test"] };
    // One thread's signature does not open another, in the mark or in an old address.
    const signature = /\.[0-9a-f]{20}@/;
    const swapped = two.mark.replace(signature, one.mark.match(signature)![0]);
    for (const [from, extra] of [
      ["someone@example.com", []],
      ["someone@example.com", ["Auto-Submitted: auto-replied"]],
      ["someone@example.com", ["List-Id: <news.example.com>"]],
      ["mailer-daemon@example.com", []],
      // Opening issues from mail is off here.
      ["someone@example.com", ["Authentication-Results: mx.cloudflare.net; dmarc=pass"]],
      ["someone@example.com", [`References: ${swapped}`]],
      ["someone@example.com", [`In-Reply-To: ${two.mark.replace("<thread.", "<thread.0")}`]],
    ] as [string, string[]][]) {
      const raw = mime({ from, to: inbox, headers: extra, text: "Hello" });
      assert.deepEqual(await portal.email(from, inbox, raw), forwarded, from + extra);
    }
    const forged = oldAddress(two.thread.id, "not the secret");
    for (const to of [forged, "replies+nonsense@memnoter.test"]) {
      const result = await portal.email("x@example.com", to, mime({ from: "x@example.com", to, text: "Hi" }));
      assert.match(result.rejected!, /does not take mail/);
    }
    assert.equal(portal.mock.comments.length, count);
  });

  test("forwards what it cannot file, and takes only so many answers", async () => {
    const { thread, headers } = await correspondent("flood@example.com");
    const send = () => portal.email("flood@example.com", inbox, mime({ from: "flood@example.com", to: inbox, headers, text: "Again" }));
    const forwarded = { outcome: "ok", rejected: null, forwarded: ["hello@memnoter.test"] };

    portal.mock.fail("AnswerCreate");
    assert.deepEqual(await send(), forwarded);
    assert.equal(under(thread).filter((comment) => comment.userId === APP_USER).length, 0);

    // Ten an hour, counting the one that failed.
    for (let i = 0; i < 9; i++) assert.deepEqual((await send()).forwarded, []);
    assert.deepEqual(await send(), forwarded);
    assert.equal(under(thread).filter((comment) => comment.userId === APP_USER).length, 9);

    thread.body = "`flood@example.com` removed their vote. Replies in this thread are no longer emailed.";
    assert.deepEqual(await send(), forwarded, "a closed thread");
    portal.mock.deleteComment(thread.id);
    assert.deepEqual(await send(), forwarded, "a deleted thread");
  });
});

describe("new mail to the support address", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal({ ...memnoterVars(), EMAIL_ISSUES: "true" });
    await portal.connect();
  });
  after(() => portal.stop());
  afterEach(() => portal.mock.failures.clear());

  const inbox = "support@memnoter.test";
  const passed = "Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass";
  const filed = { outcome: "ok", rejected: null, forwarded: [] };
  const forwarded = { outcome: "ok", rejected: null, forwarded: ["hello@memnoter.test"] };
  const from = (address: string, options: Partial<Parameters<typeof mime>[0]> = {}) =>
    mime({ from: address, to: inbox, headers: [passed], subject: "Help", text: "It broke.", ...options });
  const threadOf = (issueId: string) => portal.mock.comments.filter((comment) => comment.issueId === issueId && !comment.parentId);
  const counts = () => [portal.mock.issues.length, portal.mock.needs.length, portal.mock.comments.length];

  test("opens one private issue with their files, and replies go back to them", async () => {
    const [issuesBefore, needsBefore] = counts();
    const message = from("Ana <ana@example.com>", {
      id: "<ana-1@mail.example>",
      subject: "Re: Cards vanish after sync",
      text: "Since Tuesday, in [Cards] *again* - see @ann.\n\nPlease help.",
      files: [["photo.png", "image/png", PNG]],
    });
    assert.deepEqual(await portal.email("ana@example.com", inbox, message), filed);
    assert.deepEqual(await portal.email("ana@example.com", inbox, message), filed);
    assert.equal(portal.mock.issues.length, issuesBefore + 1, "the same message twice is one issue");
    assert.equal(portal.mock.needs.length, needsBefore + 1);

    const issue = portal.mock.issues.at(-1)!;
    assert.deepEqual([issue.title, issue.stateType, issue.labels, issue.teamId], ["Cards vanish after sync", "triage", [], "team-mem"]);
    assert.match(issue.description!, /Since Tuesday/);
    assert.match(issue.description!, /Sent by email from `Ana` at `ana@example\.com` \(not verified\)\./);
    assert.ok(portal.mock.customers.some((customer) => customer.name === "Ana" && customer.id === portal.mock.needs.at(-1)!.customerId));
    assert.match(issue.description!, /!\[photo\.png\]\(https:\/\/uploads\.linear\.app\//);
    assert.match(portal.mock.needs.at(-1)!.body!, /Email \(unverified\): `ana@example\.com`\n\nSubmitted via Memnoter\.$/);

    const [thread, ...others] = threadOf(issue.id);
    assert.equal(others.length, 0);
    assert.match(thread.body, /^Reply in this thread to email `ana@example\.com` \(not verified\)\./);
    const reply = portal.mock.addComment({ issueId: issue.id, parentId: thread.id, body: "Looking now." });
    await portal.deliver(reply);
    await until(() => reply.reactions.length, "the reply");
    const sent = portal.mail.at(-1)!;
    assert.match(sent.text, /^Hi Ana,\n/);
    assert.deepEqual([sent.to, sent.subject, sent.replyTo], ["ana@example.com", "Re: Cards vanish after sync", inbox]);
    assert.equal(sent.headers!["In-Reply-To"], "<ana-1@mail.example>");
    assert.match(sent.headers!.References, /^<thread\.[0-9a-f]{32}\.[0-9a-f]{20}@memnoter\.test> <ana-1@mail\.example>$/);
    assert.ok(sent.text.includes("You wrote:\n> Since Tuesday, in [Cards] *again* - see @ann."), "their exact words, unescaped");

    // Their answer goes into the thread, and never opens another issue.
    const answer = from("ana@example.com", { headers: [passed, ...answering(sent)], text: "Thank you." });
    await portal.email("ana@example.com", inbox, answer);
    assert.equal(portal.mock.issues.length, issuesBefore + 1);
    assert.match(portal.mock.comments.at(-1)!.body, /Thank you\./);
  });

  test("leaves automatic, bulk and unproven mail to the mailbox", async () => {
    const before = counts();
    const cloudflare = (verdict: string) => `Authentication-Results: mx.cloudflare.net; ${verdict}`;
    for (const [address, headers] of [
      ["bo@example.com", []],
      ["bo@example.com", [cloudflare("spf=pass; dkim=pass; dmarc=fail")]],
      // Only the first counts: the rest came with the message.
      ["bo@example.com", [cloudflare("dmarc=fail"), passed]],
      ["bo@example.com", ["Authentication-Results: mx.evil.test; dmarc=pass"]],
      ["bo@example.com", [cloudflare('spf=pass smtp.mailfrom="x; dmarc=pass"@evil.test; dmarc=none')]],
      ["bo@example.com", [passed, "Auto-Submitted: auto-replied"]],
      ["bo@example.com", [passed, "Precedence: bulk"]],
      ["bo@example.com", [passed, "List-Unsubscribe: <mailto:out@example.com>"]],
      ["bo@example.com", [passed, "From: victim@example.com"]],
      ["no-reply@example.com", [passed]],
      ["mailer-daemon@example.com", [passed]],
    ] as [string, string[]][]) {
      assert.deepEqual(await portal.email(address, inbox, from(address, { headers })), forwarded, address + headers);
    }
    assert.deepEqual(counts(), before);
  });

  test("takes only so many new messages from one sender", async () => {
    const before = portal.mock.issues.length;
    for (let i = 0; i < 5; i++) assert.deepEqual(await portal.email("max@example.com", inbox, from("max@example.com")), filed);
    assert.deepEqual(await portal.email("max@example.com", inbox, from("max@example.com")), forwarded);
    assert.equal(portal.mock.issues.length, before + 5);
  });

  test("forwards when Linear fails, and finishes without duplicates when the message comes again", async () => {
    let before = counts();
    portal.mock.fail("FeedbackIssueCreate");
    assert.deepEqual(await portal.email("cy@example.com", inbox, from("cy@example.com")), forwarded);
    assert.deepEqual(counts(), before);

    const message = from("cy@example.com");
    before = counts();
    portal.mock.fail("FeedbackRequestCreate");
    assert.deepEqual(await portal.email("cy@example.com", inbox, message), forwarded);
    assert.deepEqual(counts(), [before[0] + 1, before[1], before[2]]);
    assert.deepEqual(await portal.email("cy@example.com", inbox, message), filed);
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1, before[2] + 1]);
  });
});

describe("mail that could be lost", () => {
  test("is left with their server to try again when it cannot be filed or forwarded", async () => {
    const config = { replies: true, answerAddress: "support@memnoter.test", replyInbox: "replies@memnoter.test", replyTo: "hello@memnoter.test", emailFrom: "support@memnoter.test", identitySecret: "secret" };
    let rejected = 0;
    const message = {
      from: "sam@example.com",
      to: oldAddress(randomUUID(), "secret"),
      headers: new Headers(),
      raw: new Uint8Array(),
      forward: async () => Promise.reject(new Error("not verified")),
      setReject: () => void rejected++,
    };
    const services = { config: config as never, connect: async () => null, conversations: {} as never };
    // Thrown, so it is a temporary failure and not a bounce.
    await assert.rejects(receive(message, services), /Try again later/);
    await assert.rejects(receive({ ...message, to: "support@memnoter.test" }, services), /Try again later/, "ordinary mail too");
    // A new message that Linear cannot take, and the mailbox cannot either.
    const raw = mime({ from: "sam@example.com", to: "support@memnoter.test", text: "Help", headers: ["Authentication-Results: mx.cloudflare.net; dmarc=pass"] });
    const opening = { ...services, config: { ...config, emailIssues: true } as never };
    await assert.rejects(receive({ ...message, to: "support@memnoter.test", raw }, opening), /Try again later/);
    assert.equal(rejected, 0);
  });

  test("keeps every new line when stripping the quoted copy", () => {
    const quoted = "On Tue, 29 Dec 2026 at 10:00, Memnoter <a@b.c> wrote:\n> Hi,\n>\n> Fixed.";
    assert.equal(newText(`Works now.\n\n${quoted}`), "Works now.");
    assert.equal(newText("Yes.\n\nOn Tue, 29 Dec 2026, Memnoter\n<a@b.c> wrote:\n> Fixed."), "Yes.");
    for (const kept of [
      `${quoted}\n\nBelow the quote.`,
      "On it.\nOn Monday she wrote:\nthe whole chapter.",
      "New.\n\n-----Original Message-----\nFrom: someone\nOld, or maybe not.",
      "See my note\n> a line I quoted myself",
      quoted,
    ]) {
      assert.equal(newText(kept), kept);
    }
  });
});
