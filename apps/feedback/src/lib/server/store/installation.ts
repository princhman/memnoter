import type { DurableObjectState } from "@cloudflare/workers-types";
import * as v from "valibot";
import { token, settings } from "./schema";
import { decryptRecord, encryptRecord } from "./encryption";
import { step, type Claim, type Step } from "../video-claim-rules.ts";
import { BOARD_TTL_MS, REFRESH_LEASE_MS } from "../board/ttl.ts";

interface StoreEnv {
  STORE_FILE_ENCRYPTION_KEY: string;
  PUBLIC_CLIENT_ID: string;
  CLIENT_TOKEN: string;
}

const TOKEN_URL = "https://api.linear.app/oauth/token";

// One object per portal installation. No public HTTP route exposes this object.
export class InstallationStore {
  // Bumped whenever the board changes, so a slower reader cannot cache stale votes.
  private generation = 0;
  private refreshingUntil = 0;

  constructor(private state: DurableObjectState, private env: StoreEnv) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/board") return this.board(request, url);
    if (url.pathname === "/video-claim") return this.videoClaim(request);
    // Serialise the whole refresh, including the network request: OAuth refresh
    // tokens must not be rotated by two Worker instances at the same time.
    return this.state.blockConcurrencyWhile(async () => {
      const path = url.pathname;
      if (request.method === "GET" && path === "/token/valid") {
        return Response.json(await this.validToken());
      }
      if (/^\/profile-[a-f0-9]{64}$/.test(path)) {
        const key = path.slice(1);
        if (request.method === "GET") return Response.json((await this.state.storage.get<string>(key)) ?? null);
        if (request.method !== "PUT") return new Response(null, { status: 405 });
        const value = await request.text();
        v.parse(v.string(), decryptRecord(value, this.env.STORE_FILE_ENCRYPTION_KEY));
        await this.state.storage.put(key, value);
        return new Response(null, { status: 204 });
      }
      const key = path === "/token" ? "token" : path === "/settings" ? "settings" : null;
      if (!key) return new Response("Not found", { status: 404 });
      if (request.method === "GET") {
        return Response.json((await this.state.storage.get<string>(key)) ?? null);
      }
      if (request.method === "PUT") {
        const value = await request.text();
        this.validate(key, value);
        // A connected workspace is never silently replaced.
        if (request.headers.get("If-None-Match") === "*" && (await this.readable("token"))) {
          return new Response("Already connected", { status: 409 });
        }
        await this.state.storage.put(key, value);
        return new Response(null, { status: 204 });
      }
      return new Response("Method not allowed", { status: 405 });
    });
  }

  // Kept apart from the lock above so the board never waits for a token refresh.
  private async board(request: Request, url: URL): Promise<Response> {
    if (request.method === "GET") {
      const snapshot = (await this.state.storage.get<{ at: number }>("board")) ?? null;
      const refreshing = this.refreshingUntil > Date.now();
      // The first reader of a stale board rebuilds it; the others get the old one.
      if (!refreshing && snapshot && Date.now() - snapshot.at >= BOARD_TTL_MS) {
        this.refreshingUntil = Date.now() + REFRESH_LEASE_MS;
      }
      return Response.json({ snapshot, generation: this.generation, refreshing });
    }
    if (request.method === "PUT") {
      const snapshot = await request.json();
      if (url.searchParams.get("generation") === String(this.generation)) {
        await this.state.storage.put("board", snapshot);
      }
      this.refreshingUntil = 0;
      return new Response(null, { status: 204 });
    }
    if (request.method === "DELETE") {
      this.generation++;
      this.refreshingUntil = 0;
      await this.state.storage.delete("board");
      return new Response(null, { status: 204 });
    }
    return new Response("Method not allowed", { status: 405 });
  }

  private async videoClaim(request: Request): Promise<Response> {
    const { issueId, action, holder } = (await request.json()) as { issueId: string; action: Step; holder: string };
    return this.state.blockConcurrencyWhile(async () => {
      const key = `video:${issueId}`;
      const current = (await this.state.storage.get<Claim>(key)) ?? null;
      const { next, result } = step(current, action, holder, Date.now());
      if (next) await this.state.storage.put(key, next);
      else await this.state.storage.delete(key);
      // Feedback stops accepting a video after an hour, so older claims are spent.
      if (action === "claim") {
        const claims = await this.state.storage.list<Claim>({ prefix: "video:" });
        const spent = [...claims].filter(([, claim]) => Date.now() - claim.at > 2 * 60 * 60 * 1000).map(([name]) => name);
        if (spent.length) await this.state.storage.delete(spent.slice(0, 128));
      }
      return Response.json({ result });
    });
  }

  /** A record written under another encryption key counts as absent: see README.md. */
  private async readable(key: "token" | "settings") {
    const value = await this.state.storage.get<string>(key);
    if (!value) return false;
    try {
      this.validate(key, value);
      return true;
    } catch {
      return false;
    }
  }

  private validate(key: "token" | "settings", value: string) {
    return v.parse(key === "token" ? token : settings,
      decryptRecord(value, this.env.STORE_FILE_ENCRYPTION_KEY));
  }

  private async validToken() {
    if (!(await this.readable("token"))) return null;
    const encrypted = (await this.state.storage.get<string>("token"))!;
    const current = v.parse(token, decryptRecord(encrypted, this.env.STORE_FILE_ENCRYPTION_KEY));
    if (new Date(current.expiresAt).getTime() > Date.now()) return current;
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
        client_id: this.env.PUBLIC_CLIENT_ID,
        client_secret: this.env.CLIENT_TOKEN,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Failed to refresh Linear token");
    const data = v.parse(v.object({
      access_token: v.pipe(v.string(), v.nonEmpty()),
      refresh_token: v.pipe(v.string(), v.nonEmpty()),
      expires_in: v.pipe(v.number(), v.minValue(1)),
    }), await response.json());
    const refreshed = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: new Date(Date.now() + data.expires_in * 1000).toISOString(),
    };
    await this.state.storage.put("token", encryptRecord(refreshed, this.env.STORE_FILE_ENCRYPTION_KEY));
    return refreshed;
  }
}
