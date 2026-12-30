// What the Worker's own handlers share, outside SvelteKit: configuration, the
// Linear connection and the incoming email handler.
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import * as v from "valibot";
import { readConfig, type Config } from "../config.ts";
import { requester } from "../linear/request.ts";
import { token } from "../store/schema.ts";
import { storedConversations } from "./conversation.ts";
import type { Email } from "./email.ts";
import { receive, type Incoming } from "./inbound.ts";
import type { Workspace } from "./job.ts";

export interface WorkerBindings {
  INSTALLATION: DurableObjectNamespace;
  CONVERSATIONS?: DurableObjectNamespace;
  EMAIL?: { send(email: Email): Promise<unknown> };
}

export const workerConfig = (env: WorkerBindings) =>
  readConfig(env as unknown as Record<string, string | undefined>, { hosted: true });

export async function workerWorkspace(env: WorkerBindings, config: Config): Promise<Workspace | null> {
  const stored = await env.INSTALLATION.getByName("portal").fetch("https://installation/token/valid");
  if (!stored.ok) throw new Error("Unable to load Linear credentials");
  const current = v.parse(v.nullable(token), await stored.json());
  if (!current) return null;
  return {
    linear: requester(current.accessToken, config.linearApiUrl),
    fetchUpload: (url, init) =>
      fetch(url, {
        headers: { ...init?.headers, Authorization: `Bearer ${current.accessToken}` },
        redirect: "manual",
        signal: init?.signal ?? AbortSignal.timeout(30_000),
      }),
  };
}

export function workerConversations(env: WorkerBindings) {
  if (!env.CONVERSATIONS) throw new Error("Missing Cloudflare CONVERSATIONS binding");
  return storedConversations(env.CONVERSATIONS);
}

export async function receiveEmail(message: Incoming, env: WorkerBindings) {
  const config = workerConfig(env);
  await receive(message, {
    config,
    connect: () => workerWorkspace(env, config),
    conversations: workerConversations(env),
  });
}
