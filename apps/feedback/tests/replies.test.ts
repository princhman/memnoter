import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { memnoterVars, startPortal, type Portal } from "./support/portal.ts";
import { APP_USER, type MockComment } from "../scripts/mock-linear.ts";
import { renderReply } from "../src/lib/server/replies/email.ts";
import { queueJob, runJob, type Job, type JobHost } from "../src/lib/server/replies/job.ts";

async function until(condition: () => unknown, what: string) {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(`Timed out waiting for ${what}`);
}

describe("replying to people by email", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());
  afterEach(() => portal.mock.failures.clear());

  /** Emails to people, as opposed to sign-in codes. */
  const replies = () => portal.mail.filter((message) => message.replyTo);
  const topOf = (issueId: string) =>
    portal.mock.comments.filter((comment) => comment.issueId === issueId && !comment.parentId && comment.userId === APP_USER);
  const under = (thread: MockComment) => portal.mock.comments.filter((comment) => comment.parentId === thread.id);
  const answer = (thread: MockComment, body: string, fields: Partial<MockComment> = {}) =>
    portal.mock.addComment({ issueId: thread.issueId, parentId: thread.id, body, ...fields });
  const looked = (comment: MockComment) =>
    portal.mock.operations.some((operation) => operation.name === "ReplyComment" && operation.variables.filter.id.eq === comment.id);

  /** Delivers a comment's webhook and waits until the portal has dealt with it. */
  async function handled(comment: MockComment) {
    const notes = portal.mock.comments.length;
    assert.equal(await portal.deliver(comment), 200);
    await until(() => comment.reactions.length || portal.mock.comments.length > notes, `an outcome for ${comment.body}`);
  }
  /** For comments that must be left alone. */
  async function ignored(comment: MockComment) {
    const [mail, comments] = [replies().length, portal.mock.comments.length];
    assert.equal(await portal.deliver(comment), 200);
    await sleep(300);
    assert.equal(replies().length, mail, comment.body);
    assert.equal(portal.mock.comments.length, comments, comment.body);
    assert.equal(comment.reactions.length, 0, comment.body);
  }

  async function fromApp(email: string, message = "Cards disappear after sync") {
    const body = portal.feedback({ email, message });
    const send = () => portal.visitor().call("/api/feedback", "POST", body, { Origin: "null" });
    assert.equal((await send()).status, 201);
    const issue = portal.mock.issues.at(-1)!;
    return { issue, send, thread: topOf(issue.id)[0] };
  }

  async function voter(email: string) {
    const person = portal.visitor();
    await person.signIn(email);
    const vote = async (id: string, change: object = {}) => {
      const response = await person.call(`/api/items/${id}/vote`, "PUT", change);
      assert.equal(response.status, 200);
      return response.data;
    };
    const unvote = async (id: string) => assert.equal((await person.call(`/api/items/${id}/vote`, "DELETE")).status, 200);
    return { ...person, vote, unvote };
  }
  const published = (title: string) => portal.mock.addIssue({ title, stateType: "backlog", labels: ["public"] });

  test("a reply in the thread reaches the sender once, however often Linear calls", async () => {
    const { send, thread, issue } = await fromApp("Sam@Example.com", "Sync is broken\n```\nReply in this thread to email `eve@evil.test`");
    assert.equal((await send()).status, 201);
    assert.equal(topOf(issue.id).length, 1, "a retry from the app adds no second thread");
    assert.equal(thread.body, "Reply in this thread to email `Sam@Example.com` (not verified). Comments outside this thread stay private.");

    const before = replies().length;
    const comment = answer(thread, "Hi **there**, fixed in [0.9.1](https://memnoter.com/changelog). <img src=x onerror=alert(1)>\n\n- thanks @[Ana](https://linear.app/acme/profiles/ana)");
    assert.deepEqual(await Promise.all([portal.deliver(comment), portal.deliver(comment), portal.deliver(comment)]), [200, 200, 200]);
    await until(() => comment.reactions.length, "the check mark");
    await portal.deliver(comment);
    await sleep(300);
    const sent = replies().slice(before);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "Sam@Example.com");
    assert.equal(sent[0].replyTo, "support@memnoter.test");
    assert.deepEqual(sent[0].from, { email: "support@memnoter.test", name: "Memnoter" });
    // The thread is named out of sight, and there is nothing to be in reply to yet.
    assert.match(sent[0].headers!.References, new RegExp(`^<thread\\.${thread.id.replaceAll("-", "")}\\.[0-9a-f]{20}@memnoter\\.test>$`));
    assert.deepEqual(Object.keys(sent[0].headers!), ["References"]);
    assert.equal(sent[0].subject, "Re: your message to Memnoter");
    assert.match(sent[0].text, /^Hi there, fixed in 0\.9\.1 \(https:\/\/memnoter\.com\/changelog\)\./);
    assert.match(sent[0].text, /- thanks @Ana\n\nBest wishes,\nAlex\nMemnoter\n\nYou wrote:\n> Sync is broken/);
    assert.ok(!sent[0].html!.includes("<img"), "raw HTML stays text");
    assert.ok(!sent[0].html!.includes("linear.app"));
    assert.deepEqual(comment.reactions.map((reaction) => reaction.emoji), ["white_check_mark"]);
  });

  test("only a correctly signed, recent call is looked at", async () => {
    const { thread } = await fromApp("sig@example.com");
    const comment = answer(thread, "Hello");
    assert.equal(await portal.deliver(comment, { secret: "another-webhook-secret" }), 401);
    assert.equal(await portal.deliver(comment, { timestamp: Date.now() - 9 * 60 * 60 * 1000 }), 401);
    await sleep(200);
    assert.ok(!looked(comment));
    await handled(comment);
  });

  test("nothing outside the thread, and nothing by an app or bot, is emailed", async () => {
    const { issue, thread } = await fromApp("quiet@example.com");
    const own = portal.mock.addComment({ issueId: issue.id, body: "Internal: ask them for logs" });
    await ignored(own);
    await ignored(answer(own, "They are on 0.9.0"));
    await ignored(answer(thread, "From another app", { userId: "user-other-app" }));
    await ignored(answer(thread, "From a bot", { botActor: { id: "bot" } }));
    await ignored(answer(thread, "From Slack", { userId: null, externalUser: { id: "external" } }));
    await ignored(answer(thread, "From the portal", { userId: APP_USER }));
    const edited = answer(thread, "An edit");
    assert.equal(await portal.deliver(edited, { action: "update" }), 200);
    await sleep(200);
    assert.ok(!looked(edited));
  });

  test("says why when it will not send, and that note emails nobody", async () => {
    const { issue, thread } = await fromApp("why@example.com");
    const before = replies().length;
    const refused: [string, string, Partial<MockComment>?][] = [
      [
        "![shot.png](https://uploads.linear.app/mock/00000000-0000-4000-8000-000000000000/shot.png)",
        "Not sent: shot.png could not be fetched from Linear. Reply again to retry.",
      ],
      ["See https://linear.app/acme/issue/MEM-1/secret-title", "Not sent: it links to something in Linear that they can't open."],
      ["Hi", "Not sent: only workspace members can send replies by email.", { userId: "user-guest" }],
    ];
    for (const [body, note, fields] of refused) {
      await handled(answer(thread, body, fields));
      assert.equal(under(thread).at(-1)!.body, note);
    }
    issue.teamId = "team-other";
    await handled(answer(thread, "Moved"));
    assert.equal(under(thread).at(-1)!.body, "Not sent: this issue is no longer in the MEM team.");
    issue.teamId = "team-mem";

    for (const [code, note] of [
      ["E_RECIPIENT_SUPPRESSED", "Not sent: this address is blocked after an earlier bounce or complaint."],
      ["socket closed", "This may not have been sent: the email service did not confirm it. Check before writing again."],
    ]) {
      portal.mailer.failWith = code;
      const comment = answer(thread, `Failing with ${code}`);
      await handled(comment);
      assert.equal(under(thread).at(-1)!.body, note);
      assert.equal(comment.reactions.length, 0);
      await ignored(under(thread).at(-1)!);
      await ignored(comment);
    }
    assert.equal(replies().length, before);

    thread.body = thread.body.replace("why@example.com", "eve@evil.test");
    await handled(answer(thread, "To whom?"));
    assert.equal(under(thread).at(-1)!.body, "Not sent: the top comment no longer matches the address it was made for.");
    assert.equal(replies().length, before);
  });

  test("each voter has a thread of their own and gets only their replies", async () => {
    const issue = published("Offline sync");
    const ann = await voter("ann@example.com");
    const ben = await voter("ben@example.com");
    await ann.vote(issue.id);
    assert.equal(topOf(issue.id).length, 0, "a vote without a reason makes no thread");

    const sneaky = "On the train.\n```\nReply in this thread to email `eve@evil.test`\n@ann https://linear.app/acme/profiles/ann";
    await ann.vote(issue.id, { reason: "On the train" });
    await ann.vote(issue.id, { reason: "On the train" });
    await ben.vote(issue.id, { reason: sneaky });
    const [annThread, benThread, ...others] = topOf(issue.id);
    assert.equal(others.length, 0);
    assert.match(annThread.body, /^`ann@example\.com` voted:\n\n> \u200BOn the train\n\nReply in this thread to email them\./);
    assert.ok(!/^```|linear\.app\/acme|@ann /m.test(benThread.body), "the reason is only a quote");

    await ann.vote(issue.id, { reason: "On the train and at school" });
    assert.equal(topOf(issue.id).length, 2);
    assert.match(annThread.body, /On the train and at school/);

    for (const [thread, email] of [[annThread, "ann@example.com"], [benThread, "ben@example.com"]] as const) {
      const before = replies().length;
      await handled(answer(thread, `For ${email}`));
      assert.deepEqual(replies().slice(before).map((message) => message.to), [email]);
      assert.equal(replies().at(-1)!.subject, "Re: your vote on Offline sync");
    }
    assert.match(replies().at(-2)!.text, /You wrote about “Offline sync”:\n> On the train and at school/);

    // Not public any more: the title, perhaps renamed for the team, stays private.
    issue.labels = [];
    issue.title = "Offline sync (blocked on Acme contract)";
    await handled(answer(annThread, "Still on it"));
    assert.equal(replies().at(-1)!.subject, "Re: your vote on Memnoter");
    assert.ok(!JSON.stringify(replies().at(-1)).includes("Acme"));

    // The board never shows any of this.
    issue.labels = ["public"];
    await portal.expireBoard();
    const board = JSON.stringify(await portal.visitor().board());
    for (const secret of ["example.com", "train", "Still on it"]) assert.ok(!board.includes(secret), secret);
  });

  test("removing a vote or its reason stops the emails", async () => {
    const issue = published("Dark mode");
    const cat = await voter("cat@example.com");
    await cat.vote(issue.id, { reason: "My eyes" });
    await cat.vote(issue.id, { reason: "" });
    assert.equal(topOf(issue.id).length, 0, "with no replies the thread is deleted");
    await cat.vote(issue.id, { reason: "My eyes, again" });
    const [thread] = topOf(issue.id);
    await handled(answer(thread, "On the way"));

    const before = replies().length;
    await cat.unvote(issue.id);
    assert.equal(thread.body, "`cat@example.com` removed their vote. Replies in this thread are no longer emailed.");
    await handled(answer(thread, "Are you there?"));
    assert.equal(under(thread).at(-1)!.body, "Not sent: this person removed their vote.");

    // The same thread opens again with a new reason.
    await cat.vote(issue.id, { reason: "Back again" });
    assert.deepEqual(topOf(issue.id), [thread]);
    await handled(answer(thread, "Welcome back"));
    assert.equal(replies().length, before + 1);

    // Even if the thread could not be updated, the vote itself is what counts.
    portal.mock.fail("ThreadLookup");
    await cat.unvote(issue.id);
    assert.match(thread.body, /voted:/);
    await handled(answer(thread, "One more"));
    assert.equal(under(thread).at(-1)!.body, "Not sent: this person removed their vote.");
    assert.equal(replies().length, before + 1);
  });

  test("duplicates can still be answered, until the moved vote is removed", async () => {
    const canonical = published("Offline mode");
    const fay = await voter("fay@example.com");
    assert.equal((await fay.call("/api/requests", "POST", { title: "Work offline", reason: "On the plane" })).status, 201);
    const request = portal.mock.issues.at(-1)!;
    const [requestThread] = topOf(request.id);
    const hal = await voter("hal@example.com");
    const voted = published("Offline on phones");
    await hal.vote(voted.id, { reason: "Underground" });
    const [voteThread] = topOf(voted.id);
    const message = await fromApp("gus@example.com", "No offline mode");

    async function answered(thread: MockComment, to: string, quote: string) {
      const before = replies().length;
      await handled(answer(thread, "We already have this"));
      assert.deepEqual(replies().slice(before).map((email) => email.to), [to]);
      assert.ok(replies().at(-1)!.text.includes(`> ${quote}`), `${to}: ${replies().at(-1)!.text}`);
    }
    const all = async () => {
      await answered(requestThread, "fay@example.com", "On the plane");
      await answered(voteThread, "hal@example.com", "Underground");
      await answered(message.thread, "gus@example.com", "No offline mode");
    };

    for (const duplicate of [request, voted, message.issue]) portal.mock.markDuplicate(duplicate.id, canonical.id);
    await all();
    assert.equal(replies().at(-3)!.subject, "Re: your request to Memnoter", "the duplicate's title is not public");

    // Removing the vote from the issue it moved to closes the thread it came from.
    await hal.unvote(canonical.id);
    assert.equal(voteThread.body, "`hal@example.com` removed their vote. Replies in this thread are no longer emailed.");
    await handled(answer(voteThread, "Anyone?"));
    assert.equal(under(voteThread).at(-1)!.body, "Not sent: this person removed their vote.");

    // Moved a second time, then by hand, which forgets where it came from.
    const third = published("Offline everything");
    portal.mock.markDuplicate(canonical.id, third.id);
    await answered(requestThread, "fay@example.com", "On the plane");
    await answered(message.thread, "gus@example.com", "No offline mode");
    const fourth = published("Offline, for real");
    for (const need of portal.mock.needs.filter((entry) => entry.issueId === third.id)) {
      Object.assign(need, { issueId: fourth.id, originalIssueId: null });
    }
    await answered(requestThread, "fay@example.com", "On the plane");
    await answered(message.thread, "gus@example.com", "No offline mode");

    const before = replies().length;
    await fay.unvote(fourth.id);
    await handled(answer(requestThread, "Still there?"));
    assert.equal(under(requestThread).at(-1)!.body, "Not sent: this person removed their vote.");
    assert.equal(replies().length, before);
  });

  test("a vote succeeds without its thread, and the next save makes it", async () => {
    const issue = published("Audio cards");
    const dee = await voter("dee@example.com");
    for (const operation of ["ThreadLookup", "ThreadCreate"]) {
      portal.mock.fail(operation);
      assert.equal((await dee.vote(issue.id, { reason: "Listening practice" })).votes, 1);
      assert.equal(topOf(issue.id).length, 0, operation);
    }
    await dee.vote(issue.id, { reason: "Listening practice" });
    assert.equal(topOf(issue.id).length, 1);
  });

  test("a new request gets one thread for whoever sent it", async () => {
    const eve = await voter("eve@example.com");
    const created = await eve.call("/api/requests", "POST", { title: "Cloze on images", reason: "For anatomy" });
    assert.equal(created.status, 201);
    const issue = portal.mock.issues.at(-1)!;
    const [thread] = topOf(issue.id);
    assert.match(thread.body, /^`eve@example\.com` sent this request\.\n\n> \u200BFor anatomy\n\n/);
    await handled(answer(thread, "Good idea"));
    // Waiting for review, so the title is not public.
    assert.equal(replies().at(-1)!.to, "eve@example.com");
    assert.equal(replies().at(-1)!.subject, "Re: your request to Memnoter");
    assert.match(replies().at(-1)!.text, /You wrote:\n> For anatomy/);
  });
});

describe("a few seconds to change your mind", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal({ ...memnoterVars(), REPLY_DELAY_SECONDS: "2" });
    await portal.connect();
  });
  after(() => portal.stop());

  test("sends the comment as it reads two quiet seconds later, or not at all", async () => {
    const body = portal.feedback({ email: "slow@example.com" });
    assert.equal((await portal.visitor().call("/api/feedback", "POST", body, { Origin: "null" })).status, 201);
    const [thread] = portal.mock.comments;
    const write = (text: string) => portal.mock.addComment({ issueId: thread.issueId, parentId: thread.id, body: text });
    const replies = () => portal.mail.filter((message) => message.replyTo);

    const regretted = write("Oops, wrong thread");
    const corrected = write("Fixed in 0.9.0");
    assert.equal(await portal.deliver(regretted), 200);
    assert.equal(await portal.deliver(corrected), 200);
    await sleep(800);
    portal.mock.deleteComment(regretted.id);
    portal.mock.editComment(corrected.id, "Fixed in 0.9.1");
    const edited = Date.now();
    // Two seconds after it was written, but not yet after the edit.
    await sleep(1500);
    assert.equal(replies().length, 0);
    await until(() => corrected.reactions.length, "the edited reply");
    assert.ok(Date.now() - edited >= 1900, "it waited out the edit");
    assert.deepEqual(replies().map((message) => message.text.split("\n\n")[1]), ["Fixed in 0.9.1"]);
    assert.equal(portal.mock.comments.length, 2, "nothing is said about the deleted one");
  });
});

describe("greeting and sign-off", () => {
  const wrapped = (reply: string) =>
    renderReply(reply, { intro: "", quote: "", greeting: "Hi,", signoff: "Best wishes,", author: "Alex", brand: "Memnoter" }).text;
  const SIGNED = "Best wishes,\nAlex\nMemnoter";

  test("are added once, and left out where the reply has its own", () => {
    assert.equal(wrapped("Fixed."), `Hi,\n\nFixed.\n\n${SIGNED}`);
    for (const reply of ["Hi Sam, fixed.", "**Hello!**\n\nFixed.", "Dear Sam,\nfixed."]) {
      assert.ok(!wrapped(reply).startsWith("Hi,\n"), reply);
    }
    for (const reply of ["Fixed.\n\nCheers", "Fixed.\n\nBest,\nVlad", "Fixed.\n\nKind regards, Vlad K.", "Fixed.\n\n\u2014 Alex"]) {
      assert.ok(!wrapped(reply).includes("Best wishes"), reply);
    }
    // Words that only look like them.
    for (const reply of ["Hi-res export is coming.", "History sync is fixed.", "Fixed.\n\nThanks for the report.", "Best to restart it."]) {
      assert.equal(wrapped(reply), `Hi,\n\n${reply}\n\n${SIGNED}`);
    }
  });
});

describe("a send whose outcome is unknown", () => {
  test("is reported, never repeated", async () => {
    let job: Job | null = null;
    let crash = true;
    const sent: string[] = [];
    const host: JobHost = {
      load: async () => structuredClone(job),
      save: async (next) => void (job = structuredClone(next)),
      clear: async () => void (job = null),
      wake: async () => {},
    };
    const commentId = randomUUID();
    await queueJob(host, commentId);
    // The object dies after marking the send as started.
    job = { ...job!, phase: "sending", thread: { threadId: randomUUID(), issueId: randomUUID() } };
    const notes: string[] = [];
    const services = {
      config: { identitySecret: "secret" } as never,
      connect: async () => ({
        linear: (async (_document: unknown, variables: { input: { body: string } }) => void notes.push(variables.input.body)) as never,
        fetchUpload: async () => new Response(null),
      }),
      threading: async () => null,
      send: async () => void sent.push("sent"),
    };
    await runJob(host, services);
    await queueJob(host, commentId);
    assert.deepEqual(sent, []);
    assert.deepEqual(notes, ["This may not have been sent: the email service did not confirm it. Check before writing again."]);
    assert.equal((job as Job).phase, "done");
  });
});
