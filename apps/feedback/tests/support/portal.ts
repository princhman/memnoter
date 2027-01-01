// Runs the built Worker in workerd, with a mock Linear behind it and a second
// Worker standing in for Cloudflare's email binding. Build first: pnpm run test.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions, Response as WorkerResponse } from "miniflare";
import { MockLinear, type MockComment } from "../../scripts/mock-linear.ts";

export const BASE = "https://feedback.memnoter.test";
export const WEBHOOK_SECRET = "test-webhook-secret";

export const memnoterVars = () => ({
  PUBLIC_BASE_URL: BASE,
  BRAND_NAME: "Memnoter",
  LABEL_NAME: "public",
  LINEAR_TEAM_KEY: "MEM",
  AUTH_MODE: "email",
  REQUIRE_REVIEW: "true",
  EMAIL_FROM: "support@memnoter.test",
  ANSWER_ADDRESS: "support@memnoter.test",
  EMAIL_REPLY_TO: "hello@memnoter.test",
  REPLY_INBOX: "replies@memnoter.test",
  // Sent at once, except where a test is about the wait.
  REPLY_DELAY_SECONDS: "0",
  LINEAR_WEBHOOK_SECRET: WEBHOOK_SECRET,
  PUBLIC_CLIENT_ID: "test-client",
  CLIENT_TOKEN: "test-client-secret",
  COOKIE_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  STORE_FILE_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  IDENTITY_SECRET: "test-identity-secret",
  SETUP_SECRET: "test-setup-secret",
});

interface Init {
  method?: string;
  headers?: Record<string, string>;
  body?: any;
}

export async function startPortal(vars: Record<string, string> = memnoterVars()) {
  const mock = new MockLinear();
  const mail: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
    headers?: Record<string, string>;
    attachments?: { content: string; filename: string; type: string; disposition: string; contentId?: string }[];
    from: { email: string; name: string };
  }[] = [];
  /** Set to make the next send fail with this error code. */
  const mailer = { failWith: null as string | null };
  const limit = (count: number) => ({ namespace_id: String(count), simple: { limit: count, period: 60 as const } });
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      workers: [
        {
          name: "portal",
          modules: [
            { type: "ESModule", path: ".wrangler/test-worker/_worker.js" },
            ...readdirSync(".wrangler/test-worker").filter(name => name.endsWith(".html"))
              .map(name => ({ type: "Text" as const, path: ".wrangler/test-worker/" + name })),
          ],
          compatibilityDate: "2026-09-13",
          compatibilityFlags: ["nodejs_compat"],
          durableObjects: {
            INSTALLATION: { className: "InstallationStore", useSQLite: true },
            SIGN_IN: { className: "SignInStore", useSQLite: true },
            REPLIES: { className: "ReplyJob", useSQLite: true },
            CONVERSATIONS: { className: "Conversation", useSQLite: true },
            INBOX: { className: "Inbox", useSQLite: true },
          },
          ratelimits: {
            AUTH_LIMITER: limit(10),
            FEEDBACK_LIMITER: limit(5),
            VIDEO_LIMITER: limit(3),
            WRITE_LIMITER: limit(30),
            READ_LIMITER: limit(120),
          },
          bindings: vars,
          serviceBindings: { EMAIL: "mailer", ASSETS: () => new WorkerResponse("", { status: 404 }) },
          outboundService: async (request: any) => {
            const { body, ...init } = await mock.handle(request);
            return new WorkerResponse(body, init);
          },
        },
        {
          name: "mailer",
          modules: true,
          compatibilityDate: "2026-09-13",
          script: `import { WorkerEntrypoint } from "cloudflare:workers";
            export default class extends WorkerEntrypoint {
              async send(message) {
                // Attachment bytes travel on to the test as base64.
                for (const file of message.attachments ?? []) {
                  let binary = "";
                  for (const byte of new Uint8Array(file.content)) binary += String.fromCharCode(byte);
                  file.content = btoa(binary);
                }
                const answer = await (await fetch("https://mail.test/", { method: "POST", body: JSON.stringify(message) })).text();
                if (answer) throw new Error(answer);
              }
              fetch() { return new Response(null, { status: 404 }); }
            }`,
          outboundService: async (request: any) => {
            const message = await request.json();
            const failWith = mailer.failWith;
            mailer.failWith = null;
            if (failWith) return new WorkerResponse(failWith);
            mail.push(message);
            return new WorkerResponse("");
          },
        },
      ],
    }),
    // Lets a test deliver mail to the Worker's email handler.
    unsafeTriggerHandlers: true,
  });
  const listening = await mf.ready;

  let visitors = 0;
  /** A browser: its own IP address and cookie jar. */
  function visitor() {
    const ip = `10.${Math.floor(visitors / 250)}.${++visitors % 250}.1`;
    const cookies = new Map<string, string>();
    async function request(path: string, init: Init = {}) {
      const response = await mf.dispatchFetch(BASE + path, {
        redirect: "manual",
        ...init,
        headers: {
          "CF-Connecting-IP": ip,
          ...(cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
          ...init.headers,
        },
      } as any);
      for (const header of response.headers.getSetCookie()) {
        const [pair] = header.split(";");
        const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
        if (value) cookies.set(name, value);
        else cookies.delete(name);
      }
      return response;
    }
    async function call<T = any>(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
      const response = await request(path, {
        method,
        headers: { Origin: BASE, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: (await response.json()) as T, headers: response.headers };
    }
    async function signIn(email: string) {
      assert.equal((await call("/api/auth/start", "POST", { email })).status, 200);
      const code = /code is (\d{6})/.exec(mail.at(-1)!.text)![1];
      const response = await call("/api/auth/verify", "POST", { email, code });
      assert.equal(response.status, 200);
      return response;
    }
    const board = async () => (await call<{ items: any[] }>("/api/board")).data.items;
    return { ip, cookies, request, call, signIn, board };
  }

  const stub = async (binding: string, name: string) => {
    const namespace = await mf.getDurableObjectNamespace(binding);
    return namespace.get(namespace.idFromName(name));
  };
  /** Stands in for the minute after which the cached board is rebuilt. */
  const expireBoard = async () => {
    await (await stub("INSTALLATION", "portal")).fetch("https://installation/board", { method: "DELETE" });
  };

  /** The operator's real path: setup secret, redirect to Linear, callback. */
  async function connect() {
    const operator = visitor();
    const started = await operator.request("/?/connect", {
      method: "POST",
      headers: { Origin: BASE, "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" },
      body: `secret=${vars.SETUP_SECRET}`,
    });
    assert.equal(started.status, 303);
    const authorize = new URL(started.headers.get("Location")!);
    const state = authorize.searchParams.get("state")!;
    const finished = await operator.request(`/callback?code=abc&state=${state}`);
    assert.equal(finished.status, 302);
    return { operator, authorize };
  }

  const feedback = (overrides: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    message: "Cards disappear after sync\nIt happened twice today.",
    app: { version: "0.9.0", platform: "macOS" },
    ...overrides,
  });

  /** Delivers a webhook for a comment, as Linear would. */
  async function deliver(comment: MockComment, { secret = WEBHOOK_SECRET, ...options }: { secret?: string; action?: string; timestamp?: number } = {}) {
    const response = await mf.dispatchFetch(`${BASE}/api/linear/webhook`, { method: "POST", ...mock.webhook(comment, secret, options) });
    await response.arrayBuffer();
    return response.status;
  }

  /** Delivers mail to the Worker, as Email Routing would, and says what it did with it. */
  async function email(from: string, to: string, raw: string) {
    const target = new URL("/cdn-cgi/local/email", listening);
    target.search = String(new URLSearchParams({ from, to, format: "json" }));
    const result = (await (await fetch(target, { method: "POST", body: raw })).json()) as {
      outcome: string;
      rejectReason?: string;
      forwards: { recipient: string }[];
    };
    return { outcome: result.outcome, rejected: result.rejectReason ?? null, forwarded: result.forwards.map((forward) => forward.recipient) };
  }

  return { email, deliver, mailer, url: listening, mf, mock, mail, vars, visitor, stub, expireBoard, connect, feedback, stop: () => mf.dispose() };
}

export type Portal = Awaited<ReturnType<typeof startPortal>>;

export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
