import adapter from "@sveltejs/adapter-node";
import cloudflare from "@sveltejs/adapter-cloudflare";
import { appendFile } from "node:fs/promises";

const cloudflareAdapter = cloudflare();
/** @type {import('@sveltejs/kit').Adapter} */
const workerAdapter = {
  ...cloudflareAdapter,
  async adapt(builder) {
    await cloudflareAdapter.adapt(builder);
    // SvelteKit generates the HTTP handler; Wrangler also needs the named DO export.
    await appendFile(".svelte-kit/cloudflare/_worker.js",
      // SvelteKit only handles requests; incoming mail is added beside them.
      '\nimport app from "./_worker.js";\n' +
      'import { receiveEmail } from "../../src/lib/server/replies/worker.ts";\n' +
      'app.email = receiveEmail;\n' +
      'import { anyContentType } from "../../src/lib/server/uploads-entry.ts";\n' +
      'app.fetch = anyContentType(app.fetch);\n' +
      'export { Conversation } from "../../src/lib/server/replies/conversation.ts";\n' +
      'export { Inbox } from "../../src/lib/server/conversations/store.ts";\n' +
      'export { InstallationStore } from "../../src/lib/server/store/installation.ts";\n' +
      'export { SignInStore } from "../../src/lib/server/auth/sign-in-store.ts";\n' +
      'export { ReplyJob } from "../../src/lib/server/replies/reply-job.ts";\n');
  },
};

/** @type {import('@sveltejs/kit').Config} */
const config = {
  compilerOptions: {
    runes: ({ filename }) =>
      filename.split(/[/\\]/).includes("node_modules") ? undefined : true,
  },
  kit: {
    adapter: process.env.NEEDLINE_TARGET === "cloudflare" ? workerAdapter : adapter(),
  },
};

export default config;
