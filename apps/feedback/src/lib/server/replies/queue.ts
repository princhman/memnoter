import type { Config } from "../config";
import { accessToken, linearFor } from "../linear/client";
import { memoryConversations } from "./conversation";
import type { Email } from "./email";
import { queueJob, runJob, type Job, type JobHost, type JobServices, type Workspace } from "./job";

// Node has no Durable Objects or email binding: local development keeps jobs in
// memory and posts the email to EMAIL_TEST_URL.
const local = new Map<string, Job>();
const running = new Set<string>();
export const localConversations = memoryConversations();

function localHost(commentId: string, services: JobServices): JobHost {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const host: JobHost = {
    load: async () => {
      const job = local.get(commentId);
      return job ? { ...job } : null;
    },
    save: async (job) => void local.set(commentId, { ...job }),
    clear: async () => void local.delete(commentId),
    wake: async (delayMs) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (running.has(commentId)) return;
        running.add(commentId);
        await runJob(host, services).finally(() => running.delete(commentId));
      }, delayMs);
      timer.unref?.();
    },
  };
  return host;
}

/** Taken while a request is being handled: the job runs after it. */
export async function localWorkspace(config: Config): Promise<Workspace | null> {
  const token = await accessToken();
  if (!token) return null;
  return {
    linear: linearFor(token),
    // The mock serves its own "Linear files" under the same paths.
    fetchUpload: (url, init) =>
      fetch(new URL(new URL(url).pathname, config.linearApiUrl), {
        headers: { ...init?.headers, Authorization: `Bearer ${token}` },
        redirect: "manual",
        signal: init?.signal,
      }),
  };
}

export async function postTestMail(config: Config, mail: object) {
  const response = await fetch(config.testMailUrl, {
    method: "POST",
    body: JSON.stringify(mail, (key, value) => (value instanceof ArrayBuffer ? Buffer.from(value).toString("base64") : value)),
  });
  if (!response.ok) throw new Error(await response.text());
}

/** Returns once the job is recorded; the email is sent after Linear has its answer. */
export async function queueReply(config: Config, platform: App.Platform | undefined, commentId: string) {
  if (platform && "env" in platform) {
    const jobs = platform.env.REPLIES;
    if (!jobs) throw new Error("Missing Cloudflare REPLIES binding");
    const response = await jobs.getByName(commentId).fetch("https://reply/queue", {
      method: "POST",
      body: JSON.stringify({ commentId }),
    });
    if (!response.ok) throw new Error("Unable to queue the reply");
    return;
  }
  const workspace = await localWorkspace(config);
  const services: JobServices = {
    config,
    connect: async () => workspace,
    threading: localConversations.threading,
    send: (email: Email) => postTestMail(config, email),
  };
  await queueJob(localHost(commentId, services), commentId);
}
