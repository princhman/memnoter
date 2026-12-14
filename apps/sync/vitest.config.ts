import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { execFileSync } from "node:child_process";

const releasedTag = process.env.MEMNOTER_RELEASED_TAG || execFileSync("git", ["tag", "--merged", "HEAD", "--sort=-version:refname"], { encoding: "utf8" })
  .split("\n").find(tag => /^v\d+\.\d+\.\d+$/.test(tag));
if (!releasedTag) throw new Error("Fetch release tags before running released-client sync tests");
const releasedContract = execFileSync("git", ["show", `${releasedTag}:apps/sync/test/fixtures/protocol.json`], { encoding: "utf8" });

export default defineConfig({
  define: { __MEMNOTER_RELEASED_PROTOCOL__: releasedContract },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: { AUTH_SECRET: "test-secret", DEV_RETURN_CODE: "1", PDF_OWNERSHIP_UPGRADES: "1" },
      },
    }),
  ],
});
