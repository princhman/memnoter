# Memnoter feedback

The SvelteKit app serves the public request board and the private feedback API
at `feedback.memnoter.com`. It started as a snapshot of the Memnoter portal
from [Needline](https://github.com/princhman/needline). Linear holds issues,
votes and replies. Only issues marked with the public label appear on the board.

## Local development

Run these commands in `apps/feedback` with Node 22.12+ and Bun 1.4.4.
The portal keeps its own Bun lockfile outside the root pnpm workspace.

```sh
bun install --frozen-lockfile
bun run dev:mock
```

Open http://localhost:5180. Sign in with a test email address and use the
development code shown below the input. The local server simulates Linear
and email. Inspect reports at http://127.0.0.1:4310/mock/state and captured
mail at http://127.0.0.1:4310/mock/mail. Restarting resets mock data.

`bun run check` checks Svelte and TypeScript. `bun run test` builds the Worker
locally and runs tests against simulated services. CI has no production credentials.

## Production

Connect the **existing** Worker `memnoter-feedback` to `princhman/memnoter`
in Cloudflare Workers Builds under Settings > Build. Use these settings:

| Setting | Value |
| --- | --- |
| Production branch | `production` |
| Root directory | `apps/feedback` |
| Build watch paths, include | `apps/feedback/*` |
| Build command | `bun install --frozen-lockfile && bun run build:cloudflare` |
| Deploy command | Cloudflare's default Wrangler deploy command |
| Non-production builds | Off |
| Build variables | `BUN_VERSION=1.4.4`, `NODE_VERSION=22.23.1`, `SKIP_DEPENDENCY_INSTALL=true` |

The [watch path](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/)
is relative to the repository root. Confirm the first build uses the expected
release commit and the existing custom domain. The release script pushes
the annotated tag and advances `production` together. Cloudflare starts the
build on that push, independently of the desktop and iOS builds.
Connect the repository once in the dashboard. Merging this directory alone
does not enable deployment.

Keep the existing Worker secrets, email routing, OAuth callback at
`/callback` and Linear comment webhook at `/api/linear/webhook`. The Worker
reads the credentials at runtime. Never copy them into build variables.
Keep the Durable Object names and applied migration tags in `wrangler.jsonc`
stable. Changing the storage key makes existing encrypted records unreadable.
