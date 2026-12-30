import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { constants, generateKeyPairSync, privateEncrypt, createCipheriv, randomBytes } from "node:crypto";
import { BASE, memnoterVars, startPortal, type Portal } from "./support/portal.ts";
import { readConfig } from "../src/lib/server/config.ts";
import { CODE_TTL_MS, MAX_ATTEMPTS, MAX_CODES_PER_HOUR, RESEND_AFTER_MS, start, verify, type Challenge } from "../src/lib/server/auth/challenge.ts";

const form = (body: string, origin: string | null = BASE) => ({
  method: "POST",
  headers: { ...(origin ? { Origin: origin } : {}), "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" },
  body,
});

describe("connecting Linear", () => {
  let portal: Portal;
  before(async () => (portal = await startPortal()));
  after(() => portal.stop());

  const secret = "secret=test-setup-secret";

  test("needs the setup secret, the portal's own form and the state it issued", async () => {
    const stranger = portal.visitor();
    const wrong = await stranger.request("/?/connect", form("secret=guess"));
    assert.equal(wrong.status, 403);
    assert.equal(wrong.headers.get("Set-Cookie"), null);
    // SvelteKit's origin check still guards form posts.
    assert.equal((await stranger.request("/?/connect", form(secret, "https://evil.example"))).status, 403);
    assert.equal((await stranger.request("/callback?code=abc&state=anything")).status, 400);

    const operator = portal.visitor();
    const started = await operator.request("/?/connect", form(secret));
    assert.equal(started.status, 303);
    const authorize = new URL(started.headers.get("Location")!);
    assert.equal(authorize.origin + authorize.pathname, "https://linear.app/oauth/authorize");
    assert.equal(authorize.searchParams.get("redirect_uri"), `${BASE}/callback`);
    const cookie = started.headers.getSetCookie()[0];
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Max-Age=600", "Path=/callback"]) {
      assert.match(cookie, new RegExp(flag, "i"));
    }
    const state = authorize.searchParams.get("state")!;
    // Another browser cannot use the operator's state.
    assert.equal((await stranger.request(`/callback?code=abc&state=${state}`)).status, 400);
    assert.equal((await operator.request("/callback?code=abc&state=forged")).status, 400);
    assert.equal(portal.mock.operations.length, 0);

    const again = await operator.request("/?/connect", form(secret));
    const next = new URL(again.headers.get("Location")!).searchParams.get("state")!;
    assert.notEqual(next, state);
    const finished = await operator.request(`/callback?code=abc&state=${next}`);
    assert.equal(finished.status, 302);
    assert.deepEqual(portal.mock.issueLabels.map((label) => label.name), ["public"]);
    // The state is spent.
    assert.equal((await operator.request(`/callback?code=abc&state=${next}`)).status, 400);
  });

  test("never replaces a connected workspace", async () => {
    const operator = portal.visitor();
    assert.equal((await operator.request("/?/connect", form(secret))).status, 409);
    // Even with a matching state, for instance from a link started before connecting.
    operator.cookies.set("linear_oauth_state", "planted");
    assert.equal((await operator.request("/callback?code=abc&state=planted")).status, 409);
    const store = await portal.stub("INSTALLATION", "portal");
    const current = await (await store.fetch("https://installation/token")).json();
    const replace = await store.fetch("https://installation/token", {
      method: "PUT",
      headers: { "If-None-Match": "*" },
      body: current as string,
    });
    assert.equal(replace.status, 409);
  });

  test("leaves cross-origin form posts blocked everywhere else", async () => {
    for (const path of ["/?/connect", "/api/requests", "/api/auth/start"]) {
      assert.equal((await portal.visitor().request(path, form("a=1", "https://evil.example"))).status, 403, path);
    }
  });
});

describe("a private team the app was not given", () => {
  let portal: Portal;
  before(async () => (portal = await startPortal()));
  after(() => portal.stop());

  test("fails setup naming the team, saves nothing and can be retried", async () => {
    const teams = portal.mock.teams;
    portal.mock.teams = teams.filter((team) => team.key !== "MEM");
    const operator = portal.visitor();
    const connect = async () => {
      const started = await operator.request("/?/connect", form("secret=test-setup-secret"));
      const state = new URL(started.headers.get("Location")!).searchParams.get("state");
      return operator.request(`/callback?code=abc&state=${state}`);
    };
    const failed = await connect();
    assert.equal(failed.status, 400);
    assert.match(await failed.text(), /cannot see team MEM\. Give the app access/);
    assert.deepEqual([portal.mock.issueLabels, portal.mock.projectLabels], [[], []]);
    const store = await portal.stub("INSTALLATION", "portal");
    assert.equal(await (await store.fetch("https://installation/token")).json(), null);

    portal.mock.teams = teams;
    assert.equal((await connect()).status, 302);
  });
});

describe("email sign-in", () => {
  let portal: Portal;
  before(async () => {
    portal = await startPortal();
    await portal.connect();
  });
  after(() => portal.stop());

  test("emails a code that works once and sets an expiring session cookie", async () => {
    const visitor = portal.visitor();
    const started = await visitor.call("/api/auth/start", "POST", { email: "  Ann@Example.com " });
    assert.deepEqual([started.status, started.data], [200, {}], "the code is never in the response");
    const mail = portal.mail.at(-1)!;
    assert.equal(mail.to, "ann@example.com");
    assert.deepEqual(mail.from, { email: "support@memnoter.test", name: "Memnoter" });
    const code = /(\d{6})/.exec(mail.text)![1];

    // A second code is refused during the cooldown, whoever asks.
    assert.equal((await portal.visitor().call("/api/auth/start", "POST", { email: "ann@example.com" })).status, 429);

    const verified = await visitor.call("/api/auth/verify", "POST", { email: "ann@example.com", code });
    assert.equal(verified.status, 200);
    const cookie = verified.headers.get("Set-Cookie")!;
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Max-Age=2592000", "Path=/"]) {
      assert.match(cookie, new RegExp(flag, "i"));
    }
    assert.ok(!cookie.includes("ann"), "the cookie is encrypted");
    assert.equal((await portal.visitor().call("/api/auth/verify", "POST", { email: "ann@example.com", code })).status, 401);
  });

  test("a code dies after too many wrong guesses", async () => {
    const visitor = portal.visitor();
    await visitor.call("/api/auth/start", "POST", { email: "guess@example.com" });
    const code = /(\d{6})/.exec(portal.mail.at(-1)!.text)![1];
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      assert.equal((await visitor.call("/api/auth/verify", "POST", { email: "guess@example.com", code: wrong })).status, 401);
    }
    assert.equal((await visitor.call("/api/auth/verify", "POST", { email: "guess@example.com", code })).status, 401);
  });

  test("limits requests from one address", async () => {
    const visitor = portal.visitor();
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await visitor.call("/api/auth/start", "POST", { email: `flood${i}@example.com` })).status;
    }
    assert.equal(last, 429);
  });

  test("expired and unsealed cookies are not sessions", async () => {
    const seal = (value: object) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(portal.vars.COOKIE_ENCRYPTION_KEY, "base64"), iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      return [iv, data, cipher.getAuthTag()].map((part) => part.toString("base64url")).join(".");
    };
    const signedIn = async (value: object) => {
      const visitor = portal.visitor();
      visitor.cookies.set("user", seal(value));
      const response = await visitor.call("/api/requests", "POST", { title: "" });
      return response.status !== 401;
    };
    assert.equal(await signedIn({ kind: "email", email: "a@b.co", exp: Date.now() + 60_000 }), true);
    assert.equal(await signedIn({ kind: "email", email: "a@b.co", exp: Date.now() - 1 }), false);
    assert.equal(await signedIn({ kind: "email", email: "a@b.co" }), false);
    // A bridge identity means nothing to an email portal.
    assert.equal(await signedIn({ email: "a@b.co", name: "A", company: "B" }), false);
  });

  test("signing out clears the session", async () => {
    const visitor = portal.visitor();
    await visitor.signIn("out@example.com");
    assert.equal((await visitor.request("/logout")).status, 302);
    assert.equal(visitor.cookies.has("user"), false);
  });
});

describe("the demo configuration (sign-in bridge)", () => {
  let portal: Portal;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  before(async () => {
    const vars: Record<string, string> = {
      ...memnoterVars(),
      BRAND_NAME: "Needline",
      LABEL_NAME: "needline",
      AUTH_MODE: "bridge",
      REQUIRE_REVIEW: "false",
      AUTH_URL: "https://bridge.example/login",
      JWT_ENCRYPTION_PUBLIC_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
    };
    delete vars.LINEAR_TEAM_KEY;
    delete vars.IDENTITY_SECRET;
    portal = await startPortal(vars);
    await portal.connect();
  });
  after(() => portal.stop());

  async function bridge(name: string, company: string) {
    const visitor = portal.visitor();
    const identity = JSON.stringify({ email: `${name}@x.co`, name, company });
    const signed = privateEncrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(identity));
    assert.equal((await visitor.request(`/callback/company?user=${signed.toString("base64url")}`)).status, 302);
    return visitor;
  }

  test("matches companies by exact name and weighs urgent requests", async () => {
    // The first team Linear offers is used when no team key is set.
    const issue = portal.mock.addIssue({ title: "Demo item", teamId: "team-other", labels: ["needline"] });
    portal.mock.addIssue({ title: "Other label", labels: ["needline-old"] });
    portal.mock.customers.push({ id: "customer-anna", name: "Anna", externalIds: [] });
    portal.mock.addNeed({ issueId: issue.id, customerId: "customer-anna", body: "Anna's secret\n\nSubmitted via Needline." });
    await portal.expireBoard();

    const ann = await bridge("Ann", "Ann");
    const [item] = await ann.board();
    assert.deepEqual([item.title, item.votes, item.vote], ["Demo item", 1, null]);
    assert.equal((await ann.board()).length, 1);

    const urgent = await ann.call(`/api/items/${issue.id}/vote`, "PUT", { urgent: true, reason: "Soon" });
    assert.deepEqual(urgent.data, { votes: 3, vote: { reason: "Soon", urgent: true } });
    assert.notEqual(portal.mock.needs.at(-1)!.customerId, "customer-anna");

    const anna = await bridge("Anna", "Anna");
    assert.equal((await anna.board())[0].vote.reason, "Anna's secret");
    // Requests the old portal wrote still read back.
    portal.mock.needs[0].body = "Old reason\n\n**Email:** a@x.co\n\n_Submitted via Needline._";
    assert.equal((await anna.board())[0].vote.reason, "Old reason");
  });

  test("has no email sign-in and no feedback endpoint", async () => {
    const visitor = portal.visitor();
    assert.equal((await visitor.call("/api/auth/start", "POST", { email: "a@b.co" })).status, 404);
    const response = await visitor.call("/api/feedback", "POST", portal.feedback());
    assert.equal(response.status, 503);
    const page = await (await visitor.request("/")).text();
    assert.match(page, /class="dark" data-brand="needline"/);
  });
});

describe("configuration", () => {
  const valid = memnoterVars();
  const error = (overrides: Record<string, string>) => {
    try {
      readConfig({ ...valid, ...overrides }, { hosted: true });
    } catch (failure) {
      return (failure as Error).message;
    }
    return null;
  };

  test("names what is wrong without repeating any value", () => {
    assert.equal(error({}), null);
    const cases: [Record<string, string>, RegExp][] = [
      [{ AUTH_MODE: "s3cret-value" }, /^AUTH_MODE/],
      [{ REQUIRE_REVIEW: "yes" }, /^REQUIRE_REVIEW/],
      [{ LINEAR_TEAM_KEY: "mem team" }, /^LINEAR_TEAM_KEY/],
      [{ PUBLIC_BASE_URL: "s3cret-value" }, /^PUBLIC_BASE_URL/],
      [{ COOKIE_ENCRYPTION_KEY: "s3cret-value" }, /^COOKIE_ENCRYPTION_KEY/],
      [{ SETUP_SECRET: "s3cret-value" }, /^SETUP_SECRET/],
      [{ IDENTITY_SECRET: "", EMAIL_FROM: "" }, /^Missing configuration: IDENTITY_SECRET, EMAIL_FROM$/],
      // Mail forwarded here would come straight back.
      [{ ANSWER_ADDRESS: "support@memnoter.test", EMAIL_REPLY_TO: "support+team@memnoter.test" }, /^ANSWER_ADDRESS and EMAIL_REPLY_TO/],
      [{ DEV_RETURN_CODE: "1" }, /^DEV_RETURN_CODE/],
      [{ MAX_VIDEO_MB: "s3cret-value" }, /^MAX_VIDEO_MB/],
      [{ MAX_VIDEO_MB: "0" }, /^MAX_VIDEO_MB/],
      [{ MAX_VIDEO_MB: "500" }, /^MAX_VIDEO_MB/],
      [{ LINEAR_TEST_API_URL: "https://s3cret-value.example/graphql" }, /^LINEAR_TEST_API_URL/],
    ];
    for (const [overrides, expected] of cases) {
      const message = error(overrides)!;
      assert.match(message, expected);
      assert.ok(!message.includes("s3cret-value"), message);
    }
  });

  test("a misconfigured Worker answers 503 and says nothing more", async () => {
    const portal = await startPortal({ ...memnoterVars(), IDENTITY_SECRET: "" });
    try {
      const visitor = portal.visitor();
      const page = await visitor.request("/");
      assert.equal(page.status, 503);
      assert.doesNotMatch(await page.text(), /IDENTITY/);
      const api = await visitor.call("/api/feedback", "POST", portal.feedback());
      assert.equal(api.status, 503);
      assert.equal(api.headers.get("Access-Control-Allow-Origin"), "*");
    } finally {
      await portal.stop();
    }
  });
});

describe("sign-in code rules", () => {
  const at = (now: number, state: Challenge | null, hash = "right") => start(state, hash, now);

  test("expire, resend slowly and stop after a few an hour", () => {
    const first = at(0, null).next!;
    assert.equal(verify(first, "right", CODE_TTL_MS).ok, true);
    assert.equal(verify(first, "right", CODE_TTL_MS + 1).ok, false);
    assert.equal(at(RESEND_AFTER_MS - 1, first).retryAfterMs, 1);
    let state = first;
    for (let i = 1; i < MAX_CODES_PER_HOUR; i++) state = at(i * RESEND_AFTER_MS, state).next!;
    assert.ok(at(MAX_CODES_PER_HOUR * RESEND_AFTER_MS, state).retryAfterMs > 0);
    assert.equal(at(60 * 60 * 1000, state).retryAfterMs, 0);
    assert.equal(verify(null, "right", 0).ok, false);
  });
});
