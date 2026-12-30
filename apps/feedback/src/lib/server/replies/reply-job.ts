// The Durable Object behind a job, one per comment. Its alarm does the work, so
// Linear gets its answer at once. No public route reaches it.
import type { DurableObjectState } from "@cloudflare/workers-types";
import { queueJob, runJob, type Job, type JobHost } from "./job.ts";
import { workerConfig, workerConversations, workerWorkspace, type WorkerBindings } from "./worker.ts";

export class ReplyJob {
  private host: JobHost;

  constructor(
    private state: DurableObjectState,
    private env: WorkerBindings,
  ) {
    const { storage } = state;
    this.host = {
      load: async () => (await storage.get<Job>("job")) ?? null,
      save: async (job) => {
        await storage.put("job", job);
        await storage.sync();
      },
      clear: async () => {
        await storage.deleteAlarm();
        await storage.deleteAll();
      },
      wake: (delayMs) => storage.setAlarm(Date.now() + delayMs),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const { commentId } = (await request.json()) as { commentId: string };
    await queueJob(this.host, commentId);
    return new Response(null, { status: 204 });
  }

  async alarm() {
    const config = workerConfig(this.env);
    await runJob(this.host, {
      config,
      connect: () => workerWorkspace(this.env, config),
      threading: (threadId) => workerConversations(this.env).threading(threadId),
      send: async (email) => {
        if (!this.env.EMAIL) throw Object.assign(new Error("E_NOT_CONFIGURED"), { code: "E_NOT_CONFIGURED" });
        await this.env.EMAIL.send(email);
      },
    });
  }
}
