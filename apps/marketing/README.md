# memnoter.com

The standalone marketing site. The desktop app stays in `apps/shared-ui/` and `apps/desktop/`;
the site build packages static files and requires no workspace dependency install.
It uses the approved assets in `../../brand/` without maintaining another master.

## Build and preview

From the repository root, with Node 22+ and internet access:

```sh
node apps/marketing/build.mjs
bun run --cwd apps/marketing preview
```

The preview uses Wrangler from the workspace's sync package. If needed, install
it with `bun install --filter memnoter-sync`. Open http://127.0.0.1:4173 to
check the site, including `/changelog`, `/support`, and `/privacy`. Rebuild after editing source
files.

The build embeds direct links for the newest stable release with all four
uploaded installers (Mac Apple silicon and Intel, Windows x64 and Linux x64).
During a partial rollout it uses the previous complete release. Downloads work
with JavaScript disabled. The build fails if GitHub is unavailable or no
complete release can be found.

The build renders GitHub release history at `/changelog` using the standalone
Markdown-It 15.0.3 bundle and MIT license in `vendor/`. Between site builds,
`worker.js` uses a five-minute cached GitHub API request for the ten most recent
releases to refresh desktop installer links. For `/changelog`, it caches the
full release history for five minutes and uses the same Markdown renderer as
the build. If a refresh fails or can't supply a complete set of installers or
release notes, the Worker serves the build-time content. iPhone and iPad
downloads go directly to the App Store.

Run the offline regression tests with `node --test apps/marketing/marketing.test.mjs`.

## Hosting

Cloudflare Workers static assets plus `worker.js` (`wrangler.jsonc`), serving `memnoter.com`
and `www.memnoter.com`. Cloudflare deploys it from `main` through the
dashboard's Git integration; never deploy it by hand.

## Editing

- `index.html`: copy, layout, metadata, and direct download links.
- `demo.js`: the homepage note-to-review demo and platform-aware download controls.
- `support.html`: the support page at `/support`, also the App Store support URL.
- `privacy.html`: the privacy policy at `/privacy`, also the App Store privacy policy URL. This is the published policy, not a draft.
- `terms.html`: draft terms, left out of the build and unlinked until approved.
- `styles.css`: responsive styles and reduced-motion support.
- `screenshots/`: cropped product frames, light and dark, in AVIF and WebP. The TanStack dev badge is painted out. Review was only captured in light, so that frame stays on the light shot.
- `build.mjs`: asset packaging and verified release links.
- `worker.js`: keeps release notes and download links current between deploys.

The homepage starts with a static note and a native answer disclosure. As the
desk approaches the viewport, it loads a self-contained iframe with the shared
TipTap editor, compact selection toolbar, card parser, review face, grade
controls and FSRS scheduler. The demo uses an in-memory Yjs document and never
saves a grade. The iframe keeps
app styles and fonts inside the desk. The release listing and native platform
disclosure work before JavaScript loads.

`editor/` is the checked-in Vite output. Cloudflare's existing site build copies
it as static assets. From the repository root, refresh it when demo code or a
shared editor or review dependency changes, and include the generated changes:

```sh
bun install --frozen-lockfile --filter memnoter-shared-ui
bun run --cwd apps/shared-ui build:marketing-demo
node apps/marketing/build.mjs
```

The page images in `screenshots/` are crops of real product captures, one per
theme. `og.png` is the link preview.
Branding and the font license are copied into the output at build time.
