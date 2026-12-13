# Memnoter web build

Download the [WASI SDK 30 release archive](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-30)
for your OS and CPU, then extract it. Set `WASI_SDK_PATH` to the extracted
directory containing `bin/clang`. Install Node 24, pnpm and Rust, then run
these commands from the repository root.

```sh
export WASI_SDK_PATH=/path/to/extracted/wasi-sdk
rustup target add wasm32-wasip1
pnpm install --frozen-lockfile
./scripts/build-web-core.sh
pnpm --filter memnoter-shared-ui build:web
pnpm --filter memnoter-shared-ui preview:web
```

Vite writes the site to `apps/shared-ui/dist-web/`.

## Hosting

In Cloudflare Workers Builds, connect this repository to the `memnoter-app`
Worker and use these settings.

| Setting | Value |
| --- | --- |
| Root directory | Repository root |
| Config file | `wrangler.jsonc` at the repository root |
| Build command | `./scripts/build-web-release.sh` |
| Deploy command | Cloudflare default |
| Production branch | `web-release` |
| Non-production branch builds | Off |
| Custom domain | `app.memnoter.com` |

After pushing a release tag, `scripts/tag-release.sh` advances `web-release`
to the tagged commit. Workers Builds deploys that commit.

## Test the built app

Install Playwright's headless Chromium. On Linux, add `--with-deps` if you
need the browser's system dependencies.

```sh
pnpm --filter memnoter-shared-ui exec playwright install --only-shell chromium
./scripts/check-web-app.sh
```

The check rebuilds the site against a temporary local sync Worker and runs
`apps/shared-ui/tests/web-app.built.mjs`. Run the build commands again to
preview with the default sync endpoint. `pnpm check:ci` runs the same web
check when `WASI_SDK_PATH` is set, including with `--quick`.
