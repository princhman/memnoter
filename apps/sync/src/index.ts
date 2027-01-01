// Sync service entry point for sync.memnoter.com.
import { TOKEN_TTL_MS, signFeedbackAssertion, signToken, verifyToken, type Claims } from "./token";
import type { Env } from "./env";
import type { KeyInfo } from "./vault";
import { blobKey, fileKey, goneKey } from "./storage";
import {
  OWNERSHIP_FENCE_HEADER, PROTOCOL_HEADER, UPDATE_REQUIRED_MESSAGE, isSupportedProtocol,
  AUTH_PROTOCOL_PREFIX,
  FEEDBACK_ASSERTION_PATH,
  FEEDBACK_VERIFICATION_PATH,
  MAX_FILE_BYTES,
  MAX_LARGE_BLOB_BYTES,
  SYNC_PROTOCOL, SYNC_CONTRACT,
  isValidBlobId,
  isValidFileId,
} from "../../shared-ui/src/lib/sync/protocol";

// Only Durable Object classes and the default handler may be exported here.
export { Vault } from "./vault";
export { Account } from "./account";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": `Authorization, Content-Type, ${PROTOCOL_HEADER}, ${OWNERSHIP_FENCE_HEADER}`,
  "Access-Control-Max-Age": "86400",
};

export default {
  async fetch(request, env): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    try {
      const response = await route(request, env);
      if (response.status === 101) return response;
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      console.error("Request failed", error);
      return json({ error: "Server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;

  if (pathname.startsWith("/v1/auth/")) {
    if (!(await withinAuthLimit(request, env))) return json({ error: "Too many attempts. Try again in a minute." }, 429);
    if (pathname === "/v1/auth/start" && method === "POST") return startSignIn(request, env);
    if (pathname === "/v1/auth/verify" && method === "POST") return verifySignIn(request, env);
    return json({ error: "Not found" }, 404);
  }

  if (pathname === "/v1/sync") return connect(request, env);

  const claims = await authenticate(request, env);
  if (!claims) return json({ error: "Sign in again" }, 401);
  const vault = env.VAULT.getByName(claims.sub);
  if (pathname === SYNC_CONTRACT.paths.account && method === "DELETE") {
    // A signed token can retry its own deletion even after the vault has closed.
    if (!(await vault.deleteAccount(claims.sub, claims.iat))) return json({ error: "Sign in again" }, 401);
    await env.ACCOUNT.getByName(claims.email).deleteIfMatches(claims.sub);
    return json({ ok: true });
  }
  if (!(await vault.authorize(claims.sub, claims.iat))) return json({ error: "Sign in again" }, 401);

  if (pathname === FEEDBACK_ASSERTION_PATH && method === "GET" && env.FEEDBACK_SIGNING_KEY) {
    const account = env.ACCOUNT.getByName(claims.email);
    if (claims.emailVerified !== true && !(await account.feedbackVerified(claims.sub, claims.iat))) {
      return json({ error: "Verify your email to see account conversations" }, 403);
    }
    const audience = (env.FEEDBACK_BASE_URL || "https://feedback.memnoter.com").replace(/\/$/, "");
    const assertion = await signFeedbackAssertion(claims, env.FEEDBACK_SIGNING_KEY, audience);
    return Response.json({ assertion }, { headers: { "Cache-Control": "no-store" } });
  }
  if (pathname === FEEDBACK_VERIFICATION_PATH && env.FEEDBACK_SIGNING_KEY && (method === "POST" || method === "PUT")) {
    if (!(await withinAuthLimit(request, env))) return json({ error: "Too many attempts. Try again in a minute." }, 429);
    return verifyFeedbackEmail(request, env, claims);
  }

  if (pathname === "/v1/key" && method === "GET") {
    return json({ key: await vault.getKeyInfo() });
  }
  if (pathname === "/v1/key" && method === "PUT") {
    const body = await readJson<Partial<KeyInfo>>(request);
    if (!isKeyInfo(body)) return json({ error: "Invalid key info" }, 400);
    const key = await vault.setKeyInfo(body, claims.iat);
    return key ? json({ key }) : json({ error: "Sign in again" }, 401);
  }
  if (pathname === SYNC_CONTRACT.paths.capabilities && method === "GET") {
    return json(await vault.getCapabilities());
  }
  if (pathname === SYNC_CONTRACT.paths.capabilities && method === "POST") {
    const body = await readJson<{ capability?: unknown }>(request);
    if (typeof body?.capability !== "string") return json({ error: "Invalid capability" }, 400);
    const version = request.headers.get(PROTOCOL_HEADER) ?? "1";
    return vault.enableCapability(body.capability, claims.iat, version);
  }
  if (pathname === "/v1/vault" && method === "DELETE") {
    if (!(await vault.wipe(claims.iat))) return json({ error: "Sign in again" }, 401);
    return json({ ok: true });
  }

  // Encrypted images and large log blobs. Both are immutable once written.
  const object = pathname.match(/^\/v1\/(files|blobs)\/([^/]+)$/);
  if (object) {
    const [, kind, id] = object;
    const valid = kind === "files" ? isValidFileId(id) : isValidBlobId(id);
    if (!valid) return json({ error: "Invalid id" }, 400);
    const key = kind === "files" ? fileKey(claims.sub, id) : blobKey(claims.sub, id);
    const marker = kind === "files" ? goneKey(claims.sub, id) : null;
    if (marker && method === "DELETE") {
      // Headerless v0.1.5 uses protocol 1, older than any supported version,
      // so it has no deletion access. Per-vault fencing is enforced inside the
      // Vault Durable Object mutation boundary.
      const version = request.headers.get(PROTOCOL_HEADER) ?? "1";
      if (!isSupportedProtocol(version)) return json({ error: UPDATE_REQUIRED_MESSAGE }, 426);
      return vault.deleteFile(key, marker, claims.iat, version, request.headers.get(OWNERSHIP_FENCE_HEADER));
    }
    if (method === "PUT") {
      const version = request.headers.get(PROTOCOL_HEADER);
      return vault.putObject(key, marker, request, kind === "files" ? MAX_FILE_BYTES : MAX_LARGE_BLOB_BYTES, claims.iat, version, request.headers.get(OWNERSHIP_FENCE_HEADER));
    }
    if (method === "GET") {
      if (marker && await env.FILES.head(marker)) return json({ error: "File permanently deleted" }, 410);
      const stored = await env.FILES.get(key);
      if (!stored) return json({ error: "Not found" }, 404);
      return new Response(stored.body, {
        headers: { "Content-Type": "application/octet-stream", "Content-Length": String(stored.size) },
      });
    }
  }
  return json({ error: "Not found" }, 404);
}

async function withinAuthLimit(request: Request, env: Env) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip || !env.AUTH_LIMITER) return true;
  return (await env.AUTH_LIMITER.limit({ key: ip })).success;
}

async function startSignIn(request: Request, env: Env) {
  const body = await readJson<{ email?: unknown }>(request);
  const email = normalizeEmail(body?.email);
  if (!email) return json({ error: "Enter a valid email address" }, 400);

  const review = reviewCodeFor(email, env) !== undefined;
  const emailOnly = !review && env.DEV_RETURN_CODE !== "1" && !!env.EMAIL;
  const result = await env.ACCOUNT.getByName(email).startSignIn(review, emailOnly);
  if ("retryAfterMs" in result) {
    return json({ error: "A code was just sent. Wait a moment and try again.", retryAfterMs: result.retryAfterMs }, 429);
  }
  if (result.code === null) return json({ ok: true });
  if (env.DEV_RETURN_CODE === "1") return json({ ok: true, devCode: result.code });
  return sendCode(env, email, result.code, "sign-in");
}

async function verifyFeedbackEmail(request: Request, env: Env, { email, sub, iat, exp }: Claims) {
  const account = env.ACCOUNT.getByName(email);
  if (request.method === "POST") {
    if (!env.EMAIL) return json({ error: "Email sending is not configured" }, 503);
    const result = await account.startFeedbackVerification(sub, iat);
    if (!result) return json({ error: "That sync session is no longer active" }, 401);
    if ("retryAfterMs" in result) {
      return json({ error: "A code was just sent. Wait a moment to request another.", retryAfterMs: result.retryAfterMs }, 429);
    }
    return sendCode(env, email, result.code, "feedback verification");
  }
  const body = await readJson<{ code?: unknown }>(request);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) return json({ error: "Enter the 6-digit code" }, 400);
  if (!(await account.verifyFeedback(sub, iat, exp, code))) return json({ error: "That code is wrong or has expired" }, 400);
  return json({ ok: true });
}

async function sendCode(env: Env, email: string, code: string, purpose: "sign-in" | "feedback verification") {
  if (!env.EMAIL) return json({ error: "Email sending is not configured" }, 503);

  await env.EMAIL.send({
    to: email,
    from: { email: env.EMAIL_FROM, name: "Memnoter" },
    subject: `Your Memnoter code: ${code}`,
    text: `Your Memnoter ${purpose} code is ${code}. It expires in 10 minutes.\n\nIf you did not ask for it, you can ignore this email.`,
  });
  return json({ ok: true });
}

async function verifySignIn(request: Request, env: Env) {
  const body = await readJson<{ email?: unknown; code?: unknown }>(request);
  const email = normalizeEmail(body?.email);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  const reviewCode = reviewCodeFor(email, env);
  if (!email || !code || (reviewCode === undefined && !/^\d{6}$/.test(code))) {
    return json({ error: "Enter the 6-digit code" }, 400);
  }

  const verified = await env.ACCOUNT.getByName(email).verify(code, reviewCode);
  if (!verified) return json({ error: "That code is wrong or has expired" }, 401);

  const { userId, emailVerified } = verified;
  const now = Date.now();
  const claims: Claims = { sub: userId, email, iat: now, exp: now + TOKEN_TTL_MS, ...(emailVerified ? { emailVerified: true } : {}) };
  return json({ token: await signToken(claims, env.AUTH_SECRET), userId, email });
}

async function connect(request: Request, env: Env) {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected a WebSocket", { status: 426 });
  }
  const protocols = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((part) => part.trim());
  const token = protocols.find((part) => part.startsWith(AUTH_PROTOCOL_PREFIX))?.slice(AUTH_PROTOCOL_PREFIX.length);
  const claims = token ? await verifyToken(token, env.AUTH_SECRET) : null;
  if (!claims) return new Response("Sign in again", { status: 401 });
  if (!(await hasSyncAccess(env, claims.sub))) return new Response("Sync needs a subscription", { status: 402 });

  const headers = new Headers(request.headers);
  if (protocols.includes(SYNC_PROTOCOL)) headers.set("X-Selected-Protocol", SYNC_PROTOCOL);
  headers.set("X-User-Id", claims.sub);
  headers.set("X-Token-Iat", String(claims.iat));
  return env.VAULT.getByName(claims.sub).fetch(new Request(request, { headers }));
}

// Phase 4 (billing) decides this from the user's entitlement.
async function hasSyncAccess(_env: Env, _userId: string) {
  return true;
}

async function authenticate(request: Request, env: Env) {
  const header = request.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token ? verifyToken(token, env.AUTH_SECRET) : null;
}

function normalizeEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function reviewCodeFor(email: string | null, env: Env) {
  if (!email || email !== normalizeEmail(env.REVIEW_EMAIL)) return undefined;
  const code = env.REVIEW_CODE?.trim();
  // Digits only, so App Review can type it on the iOS number pad.
  return code && /^\d{12,}$/.test(code) ? code : undefined;
}

function isKeyInfo(value: Partial<KeyInfo> | null): value is KeyInfo {
  return (
    typeof value?.salt === "string" &&
    typeof value.check === "string" &&
    value.salt.length <= 128 &&
    value.check.length <= 512
  );
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}
