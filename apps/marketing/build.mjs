import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderChangelog } from './changelog.mjs';

const releasesUrl = 'https://api.github.com/repos/princhman/memnoter/releases';

async function fetchReleases(url, description) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Cannot resolve ${description}: HTTP ${response.status}`);
  return response;
}

async function listPublishedReleases(latest) {
  const releases = new Map([[latest.tag_name, latest]]);
  let incomplete = false;
  const url = new URL(releasesUrl);
  url.searchParams.set('per_page', '100');
  for (let page = 1; ; page += 1) {
    url.searchParams.set('page', String(page));
    try {
      const response = await fetchReleases(url, `release history page ${page}`);
      for (const release of await response.json()) {
        if (!release.draft && release.published_at) releases.set(release.tag_name, release);
      }
      if (!response.headers.get('link')?.includes('rel="next"')) break;
    } catch (error) {
      console.warn(`Could not load release history page ${page}: ${error.message}`);
      incomplete = true;
      break;
    }
  }
  return {
    releases: [...releases.values()].sort((a, b) => b.published_at.localeCompare(a.published_at)),
    incomplete,
  };
}

const root = new URL('./', import.meta.url);
const output = new URL('./dist/', root);
await rm(output, { recursive: true, force: true });
await mkdir(new URL('assets/', output), { recursive: true });
for (const name of ['index.html', 'support.html', 'privacy.html', 'styles.css', 'demo.js', 'robots.txt', 'sitemap.xml']) {
  await cp(new URL(name, root), new URL(name, output));
}
await cp(new URL('editor/', root), new URL('editor/', output), { recursive: true });
await mkdir(new URL('screenshots/', output), { recursive: true });
for (const name of await readdir(new URL('screenshots/', root))) {
  if (!/\.(avif|webp|png)$/.test(name)) continue;
  await cp(new URL(`screenshots/${name}`, root), new URL(`screenshots/${name}`, output));
}
for (const [source, target] of [
  ['icon-transparent.png', 'icon.png'],
  ['icon-purple-256.png', 'social-icon.png'],
  ['favicon.ico', 'favicon.ico'],
  ['memnoter-dm-sans-650.ttf', 'brand-font.ttf'],
  ['FONT-LICENSE.txt', 'FONT-LICENSE.txt'],
]) {
  await cp(new URL(`../../brand/${source}`, root), new URL(`assets/${target}`, output));
}
await cp(new URL('../shared-ui/src/assets/fonts/InterVariable.woff2', root), new URL('assets/inter.woff2', output));
// Refresh at build time: shipped pages have real links even with JavaScript disabled.
// Fail rather than publish stale or invented installer URLs.
const release = await fetchReleases(`${releasesUrl}/latest`, 'latest release').then((response) => response.json());
const formats = { 'mac-arm': /_aarch64\.dmg$/, 'mac-intel': /_x64\.dmg$/, windows: /_x64-setup\.exe$/, linux: /_amd64\.AppImage$/ };
const installers = {};
for (const [platform, pattern] of Object.entries(formats)) {
  const asset = release.assets.find(({ name }) => pattern.test(name));
  if (!asset) throw new Error(`Latest release has no ${platform} installer`);
  const url = new URL(asset.browser_download_url);
  if (url.origin !== 'https://github.com' || !url.pathname.startsWith('/princhman/memnoter/releases/download/')) {
    throw new Error('Unexpected release asset URL');
  }
  installers[platform] = url.href;
}
for (const name of ['index.html', 'download.html']) {
  let html = await readFile(new URL(name, root), 'utf8');
  for (const [platform, url] of Object.entries(installers)) {
    html = html.replaceAll(`{{${platform}}}`, url);
  }
  html = html.replaceAll('{{version}}', release.tag_name.replace(/^v/, ''));
  await writeFile(new URL(name, output), html);
}
const changelog = await readFile(new URL('changelog.html', root), 'utf8');
const { releases, incomplete } = await listPublishedReleases(release);
const olderReleases = incomplete
  ? '<p class="prose release"><a href="https://github.com/princhman/memnoter/releases">See older release notes on GitHub</a></p>'
  : '';
await writeFile(new URL('changelog.html', output), changelog
  .replace('{{older-releases}}', olderReleases)
  .replace('{{releases}}', () => renderChangelog(releases)));
console.log(`Built ${release.tag_name} → ${fileURLToPath(output)}`);
