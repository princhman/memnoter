import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { startPortal, BASE, type Portal } from "./support/portal.ts";

const UNKNOWN = "99999999-9999-4999-8999-999999999999";

describe("public board", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());

  test("feedback stays private until someone publishes it, then people vote on it", async () => {
    const app = portal.visitor();
    const sent = await app.call("/api/feedback", "POST", portal.feedback({ email: "reporter@example.com" }));
    assert.equal(sent.status, 201);
    const [issue] = portal.mock.issues;
    assert.equal(issue.stateType, "triage");
    assert.deepEqual(issue.labels, []);
    assert.equal(issue.teamId, "team-mem");
    assert.equal(portal.mock.needs.length, 1);
    assert.equal(portal.mock.needs[0].issueId, issue.id);

    const anonymous = portal.visitor();
    assert.deepEqual(await anonymous.board(), []);

    // A label alone does not publish something still in triage.
    (issue.labels as string[]).push("public");
    await portal.expireBoard();
    assert.deepEqual(await anonymous.board(), []);
    issue.stateType = "backlog";
    assert.deepEqual(await anonymous.board(), [], "the anonymous board is cached");
    await portal.expireBoard();
    assert.deepEqual(await anonymous.board(), [
      { id: issue.id, type: "issue", title: "Cards disappear after sync", status: "backlog", votes: 1, vote: null },
    ]);

    const alice = portal.visitor();
    await alice.signIn("alice@example.com");
    const voted = await alice.call(`/api/items/${issue.id}/vote`, "PUT", {});
    assert.deepEqual([voted.status, voted.data], [200, { votes: 2, vote: { reason: "", urgent: false } }]);
    // A vote refreshes the shared board at once.
    assert.equal((await anonymous.board())[0].votes, 2);

    const reason = "I study on two devices.\n```\n@alice [click](https://evil.example) ![x](https://evil.example/p.png)\n```";
    const changed = await alice.call(`/api/items/${issue.id}/vote`, "PUT", { reason, urgent: true });
    assert.deepEqual(changed.data, { votes: 2, vote: { reason, urgent: false } });
    assert.equal(portal.mock.needs.length, 2, "changing a reason does not add a vote");
    assert.deepEqual((await alice.board())[0].vote, { reason, urgent: false });
    const stored = portal.mock.needs[1];
    assert.equal(stored.priority, 0, "email portals have no urgency");
    assert.ok(!/^```|(?<!\\)\[click\]|@alice/m.test(stored.body!), "the reason is only a quote");

    // Voting again without a reason keeps the one already there.
    assert.deepEqual((await alice.call(`/api/items/${issue.id}/vote`, "PUT", {})).data.vote, { reason, urgent: false });

    const bob = portal.visitor();
    await bob.signIn("bob@example.com");
    assert.equal((await bob.board())[0].vote, null);
    const refused = await bob.call(`/api/items/${issue.id}/vote`, "DELETE");
    assert.equal(refused.status, 404);
    // Nothing a browser sends can name another person's request.
    await bob.call(`/api/items/${issue.id}/vote`, "PUT", {
      reason: "Bob's reason",
      customerNeedId: stored.id,
      customerId: stored.customerId,
    });
    assert.equal(portal.mock.needs.length, 3);
    assert.equal(portal.mock.needs.find((need) => need.id === stored.id)!.body, stored.body);
    assert.equal((await bob.call(`/api/items/${issue.id}/vote`, "DELETE")).status, 200);
    assert.ok(portal.mock.needs.some((need) => need.id === stored.id), "bob removed only his own vote");

    const removed = await alice.call(`/api/items/${issue.id}/vote`, "DELETE");
    assert.deepEqual(removed.data, { votes: 1, vote: null });
    assert.equal(portal.mock.needs.length, 1);
    // Voting again after removing works.
    assert.equal((await alice.call(`/api/items/${issue.id}/vote`, "PUT", {})).data.votes, 2);
  });

  test("the board returns nothing but public fields and the viewer's own vote", async () => {
    const issue = portal.mock.addIssue({
      title: "Export to PDF",
      description: "INTERNAL: ask finance@corp.example",
      labels: ["public"],
    });
    const carol = portal.visitor();
    await carol.signIn("carol@example.com");
    await carol.call(`/api/items/${issue.id}/vote`, "PUT", { reason: "Carol's private reason" });
    const customerId = portal.mock.needs.at(-1)!.customerId;
    // A note the team wrote against the same customer is not Carol's vote or text.
    portal.mock.addNeed({ issueId: issue.id, customerId, body: "Team note: difficult customer" });

    const dave = portal.visitor();
    await dave.signIn("dave@example.com");
    for (const viewer of [portal.visitor(), dave, carol]) {
      const response = await viewer.request("/api/board");
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      const text = await response.text();
      for (const secret of ["INTERNAL", "finance@", "carol@", "Team note", "MEM-", customerId!, "team-mem"]) {
        assert.ok(!text.includes(secret), `board leaked ${secret}`);
      }
      assert.equal(text.includes("Carol's private reason"), viewer === carol);
      for (const item of JSON.parse(text).items) {
        assert.deepEqual(Object.keys(item).sort(), ["id", "status", "title", "type", "vote", "votes"]);
      }
    }
    // Nor does the page itself.
    const page = await (await dave.request("/")).text();
    assert.ok(!page.includes("carol@") && !page.includes("Carol's private reason"));
  });

  test("only items the board shows can be voted on", async () => {
    const hidden = [
      portal.mock.addIssue({ title: "Unlabelled" }),
      portal.mock.addIssue({ title: "Near match", labels: ["public-internal", "not public"] }),
      portal.mock.addIssue({ title: "Another team", teamId: "team-other", labels: ["public"] }),
      portal.mock.addIssue({ title: "Cancelled", stateType: "canceled", labels: ["public"] }),
      portal.mock.addIssue({ title: "Duplicate", stateType: "duplicate", labels: ["public"] }),
      portal.mock.addIssue({ title: "Triage", stateType: "triage", labels: ["public"] }),
      portal.mock.addIssue({ title: "Archived", archived: true, labels: ["public"] }),
    ];
    await portal.expireBoard();
    const erin = portal.visitor();
    await erin.signIn("erin@example.com");
    const titles = (await erin.board()).map((item) => item.title);
    const needs = portal.mock.needs.length;
    for (const issue of hidden) {
      assert.ok(!titles.includes(issue.title), `${issue.title} is on the board`);
      for (const method of ["PUT", "DELETE"]) {
        const response = await erin.call(`/api/items/${issue.id}/vote`, method, method === "PUT" ? {} : undefined);
        assert.equal(response.status, 404, `${method} ${issue.title}`);
      }
    }
    for (const id of [UNKNOWN, "MEM-1", "x"]) {
      assert.equal((await erin.call(`/api/items/${id}/vote`, "PUT", {})).status, 404);
    }
    assert.equal(portal.mock.needs.length, needs);
  });

  test("changes need a signed-in user on the portal's own pages", async () => {
    const [issue] = portal.mock.issues;
    const stranger = portal.visitor();
    assert.equal((await stranger.call(`/api/items/${issue.id}/vote`, "PUT", {})).status, 401);
    assert.equal((await stranger.call(`/api/items/${issue.id}/vote`, "DELETE")).status, 401);
    assert.equal((await stranger.call("/api/requests", "POST", { title: "Hi" })).status, 401);

    const frank = portal.visitor();
    await frank.signIn("frank@example.com");
    for (const Origin of ["https://evil.example", "https://sync.memnoter.test", "null", ""]) {
      const response = await frank.call(`/api/items/${issue.id}/vote`, "PUT", {}, { Origin });
      assert.equal(response.status, 403, `origin ${Origin}`);
    }
    // A forged cookie is no session.
    const forger = portal.visitor();
    forger.cookies.set("user", "aaaa.bbbb.cccc");
    assert.equal((await forger.call(`/api/items/${issue.id}/vote`, "PUT", {})).status, 401);
  });

  test("two clicks at once are one vote", async () => {
    const issue = portal.mock.addIssue({ title: "Double click", labels: ["public"] });
    const grace = portal.visitor();
    await grace.signIn("grace@example.com");
    // The first request creates the customer, so both votes race only each other.
    await grace.call(`/api/items/${issue.id}/vote`, "PUT", {});
    await grace.call(`/api/items/${issue.id}/vote`, "DELETE");
    const results = await Promise.all([1, 2, 3].map(() => grace.call(`/api/items/${issue.id}/vote`, "PUT", {})));
    assert.deepEqual(results.map((result) => result.status), [200, 200, 200]);
    assert.equal(portal.mock.needs.filter((need) => need.issueId === issue.id).length, 1);
  });

  test("a new submission waits for review without the public label", async () => {
    const heidi = portal.visitor();
    await heidi.signIn("heidi@example.com");
    const before = portal.mock.issues.length;
    const response = await heidi.call("/api/requests", "POST", { title: "Share a module", reason: "For study groups" });
    assert.deepEqual([response.status, response.data], [201, { pending: true }]);
    const issue = portal.mock.issues.at(-1)!;
    assert.equal(portal.mock.issues.length, before + 1);
    assert.deepEqual([issue.title, issue.stateType, issue.labels, issue.teamId], ["Share a module", "triage", [], "team-mem"]);
    assert.ok(!(await heidi.board()).some((item) => item.title === "Share a module"));

    issue.labels.push("public");
    issue.stateType = "started";
    await portal.expireBoard();
    const published = (await heidi.board()).find((item) => item.id === issue.id);
    assert.deepEqual(published, {
      id: issue.id,
      type: "issue",
      title: "Share a module",
      status: "started",
      votes: 1,
      vote: { reason: "For study groups", urgent: false },
    });
    assert.equal((await heidi.call("/api/requests", "POST", { title: "  " })).status, 400);
    assert.equal((await heidi.call("/api/requests", "POST", { title: "x".repeat(201) })).status, 400);
  });

  test("projects with the label are listed and voted on like issues", async () => {
    portal.mock.projects.push(
      { id: "11111111-2222-4333-8444-555555555555", name: "Mobile app", statusType: "planned", labels: ["public"], teamIds: ["team-mem"] },
      { id: "11111111-2222-4333-8444-666666666666", name: "Other team's", statusType: "planned", labels: ["public"], teamIds: ["team-other"] },
    );
    await portal.expireBoard();
    const ivan = portal.visitor();
    await ivan.signIn("ivan@example.com");
    const items = await ivan.board();
    assert.ok(items.some((item) => item.title === "Mobile app"));
    assert.ok(!items.some((item) => item.title === "Other team's"));
    const id = "11111111-2222-4333-8444-555555555555";
    assert.equal((await ivan.call(`/api/items/${id}/vote`, "PUT", {})).data.votes, 1);
    assert.ok((await ivan.board()).find((item) => item.id === id).vote);
    assert.equal((await ivan.call(`/api/items/${id}/vote`, "DELETE")).data.votes, 0);
  });

  test("visitors arriving together all get the board", async () => {
    await portal.expireBoard();
    const boards = await Promise.all(Array.from({ length: 20 }, () => portal.visitor().board()));
    for (const board of boards) assert.deepEqual(board, boards[0]);
    assert.ok(boards[0].length > 0);
  });

  test("a stale board is rebuilt once while others are served the old one", async () => {
    const visitor = portal.visitor();
    const before = await visitor.board();
    const store = await portal.stub("INSTALLATION", "portal");
    const { generation } = (await (await store.fetch("https://installation/board")).json()) as { generation: number };
    const stale = { items: before, at: Date.now() - 120_000 };
    await store.fetch(`https://installation/board?generation=${generation}`, { method: "PUT", body: JSON.stringify(stale) });
    const walks = () => portal.mock.operations.filter((operation) => operation.name === "BoardProjects").length;
    const started = walks();
    await Promise.all(Array.from({ length: 10 }, () => portal.visitor().board()));
    assert.equal(walks() - started, 1, "ten visitors, one rebuild");
  });

  test("a busy Linear leaves the last board up", async () => {
    const visitor = portal.visitor();
    const before = await visitor.board();
    portal.mock.rateLimited = true;
    try {
      // Within the cache window nothing is asked of Linear at all.
      const asked = portal.mock.operations.length;
      assert.deepEqual(await portal.visitor().board(), before);
      assert.equal(portal.mock.operations.length, asked);
      await portal.expireBoard();
      const failed = await visitor.call("/api/board");
      assert.equal(failed.status, 503);
      assert.deepEqual(failed.data, { error: "Something went wrong. Try again shortly." });
    } finally {
      portal.mock.rateLimited = false;
    }
  });
});

describe("large workspaces", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());

  test("everything past the first page is kept, within Linear's query limit", async () => {
    const first = portal.mock.addIssue({ title: "Popular", labels: ["public"] });
    for (let i = 0; i < 620; i++) portal.mock.addNeed({ issueId: first.id });
    for (let i = 0; i < 130; i++) portal.mock.addIssue({ title: `Idea ${i}`, labels: ["public"] });
    for (let i = 0; i < 60; i++) {
      portal.mock.projects.push({
        id: `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`,
        name: `Project ${i}`,
        statusType: "started",
        labels: ["public"],
        teamIds: ["team-mem"],
      });
    }
    const items = await portal.visitor().board();
    assert.equal(items.length, 191);
    assert.equal(items.find((item) => item.id === first.id).votes, 620);

    // One person's votes span more than a page too.
    const judy = portal.visitor();
    await judy.signIn("judy@example.com");
    await judy.call(`/api/items/${first.id}/vote`, "PUT", {});
    const customerId = portal.mock.needs.at(-1)!.customerId;
    const others = portal.mock.issues.slice(1, 80);
    for (const issue of others) {
      portal.mock.addNeed({ issueId: issue.id, customerId, body: "Submitted via Memnoter." });
    }
    await portal.expireBoard();
    assert.equal((await judy.board()).filter((item) => item.vote).length, 80);
    assert.ok(Math.max(...portal.mock.operations.map((operation) => operation.complexity)) <= 10_000);
  });
});

describe("review off", () => {
  let portal: Portal;
  before(async () => {
    const { memnoterVars } = await import("./support/portal.ts");
    portal = await startPortal({ ...memnoterVars(), REQUIRE_REVIEW: "false" });
    await portal.connect();
  });
  after(() => portal.stop());

  test("a submission is labelled and shown straight away", async () => {
    const kim = portal.visitor();
    await kim.signIn("kim@example.com");
    const response = await kim.call("/api/requests", "POST", { title: "Night mode" }, { Origin: BASE });
    assert.equal(response.status, 201);
    assert.equal(response.data.item.title, "Night mode");
    assert.equal(response.data.item.votes, 1);
    const issue = portal.mock.issues.at(-1)!;
    assert.deepEqual([issue.labels, issue.stateType], [["public"], "backlog"]);
    assert.deepEqual((await portal.visitor().board()).map((item) => item.title), ["Night mode"]);
  });
});
