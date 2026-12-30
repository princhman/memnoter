# Memnoter feedback

The React and Vite portal on Cloudflare Workers serves the public request board and the private feedback API
at `feedback.memnoter.com`. It started as a snapshot of the Memnoter portal
from [Needline](https://github.com/princhman/needline). Linear holds issues,
votes and replies. Only issues marked with the public label appear on the board.

## Local development

Run these commands in `apps/feedback` with Node 22.12+ and pnpm 10.5.2.
The portal uses the root pnpm lockfile and imports shared-ui's button, input and design tokens.

```sh
pnpm install --frozen-lockfile --filter memnoter-feedback --filter memnoter-shared-ui
pnpm run dev:mock
```

Open http://localhost:5180. Sign in with a test email address and use the
development code shown below the input. The local server simulates Linear
and email. Inspect reports at http://127.0.0.1:4310/mock/state and captured
mail at http://127.0.0.1:4310/mock/mail. Restarting resets mock data.

`pnpm run check` checks TypeScript. `pnpm run test` builds the Worker
locally and runs tests against simulated services. CI has no production credentials.

## Production

Connect the **existing** Worker `memnoter-feedback` to `princhman/memnoter`
in Cloudflare Workers Builds under Settings > Build. Use these settings:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | `apps/feedback` |
| Build watch paths, include | `apps/feedback/*`, `apps/shared-ui/*`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` |
| Build command | `pnpm install --frozen-lockfile --filter memnoter-feedback --filter memnoter-shared-ui && pnpm run build:cloudflare` |
| Deploy command | Cloudflare's default Wrangler deploy command |
| Non-production builds | Off |
| Build variables | `PNPM_VERSION=10.5.2`, `NODE_VERSION=22.23.1`, `SKIP_DEPENDENCY_INSTALL=true` |

The [watch path](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/)
is relative to the repository root. Confirm the first build uses the expected
main commit and the existing custom domain. Connecting the repository is a
one-time dashboard change, separate from merging this directory.

Keep the existing Worker secrets, email routing, OAuth callback at
`/callback` and Linear comment webhook at `/api/linear/webhook`. The Worker
reads the credentials at runtime. Never copy them into build variables.
Keep the Durable Object names and applied migration tags in `wrangler.jsonc`
stable. Changing the storage key makes existing encrypted records unreadable.
