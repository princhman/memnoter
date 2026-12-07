# memnoter.com

The standalone marketing site. The desktop app stays in `apps/shared-ui/` and `apps/desktop/`;
the site build packages static files and requires no workspace dependency install.
It uses the approved assets in `../../brand/` without maintaining another master.

## Build and preview

From the repository root, with Node 22+ and internet access:

```sh
node apps/marketing/build.mjs
pnpm --dir apps/marketing preview
```

The preview uses Wrangler from the workspace's sync package. If needed, install
it with `pnpm install --filter memnoter-sync`. Open http://127.0.0.1:4173 to
check the site, including `/changelog`, `/support`, and `/privacy`. Rebuild after editing source
files.

The build resolves the latest published GitHub release and matches the macOS
Apple silicon DMG, macOS Intel DMG, Windows x64 EXE, and Linux x64 AppImage.
It embeds direct installer URLs in the HTML, so downloads also work without
JavaScript. The build fails if GitHub is unavailable or a required installer is
missing. Other formats link to GitHub.

The same build fetches the published GitHub release history and renders the
Markdown notes at `/changelog`. The Worker uses this page as a fallback when
GitHub is unavailable. The build uses the standalone Markdown-It 15.0.3 bundle
and its MIT license in `vendor/` so it can run without installing packages.

`worker.js` keeps the page on the newest release without a redeploy: for HTML
requests it reads the tag that `releases/latest` redirects to (cached for five
minutes) and rewrites the installer links and displayed version. If GitHub is
unreachable it serves the links baked in at build time. It assumes installer
names keep the `Memnoter_<version>_` prefix, which the build checks.

For `/changelog`, the Worker fetches public GitHub release history with a
five-minute cache and renders it with the same Markdown renderer as the build.
A failed or incomplete refresh serves the build-time changelog. iPhone and
iPad downloads go directly to the App Store.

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
pnpm install --frozen-lockfile --filter memnoter-shared-ui
pnpm --dir apps/shared-ui build:marketing-demo
node apps/marketing/build.mjs
```

The page images in `screenshots/` are crops of real product captures, one per
theme. `og.png` is the link preview.
Branding and the font license are copied into the output at build time.
