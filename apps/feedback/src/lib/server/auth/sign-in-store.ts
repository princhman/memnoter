import type { DurableObjectState } from "@cloudflare/workers-types";
import { start, verify, type Challenge } from "./challenge.ts";

// One object per email address. No public HTTP route exposes it.
export class SignInStore {
  constructor(private state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const { codeHash } = (await request.json()) as { codeHash: string };
    return this.state.blockConcurrencyWhile(async () => {
      const current = (await this.state.storage.get<Challenge>("challenge")) ?? null;
      if (path === "/start") {
        const { next, retryAfterMs } = start(current, codeHash, Date.now());
        if (next) await this.state.storage.put("challenge", next);
        return Response.json({ retryAfterMs });
      }
      if (path === "/verify") {
        const { next, ok } = verify(current, codeHash, Date.now());
        if (next) await this.state.storage.put("challenge", next);
        return Response.json({ ok });
      }
      return new Response("Not found", { status: 404 });
    });
  }
}
