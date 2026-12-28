import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { listPublishedReleases, renderChangelog } from './changelog.mjs';
import { releasesUrl, latestCompleteRelease } from './releases.mjs';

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

const root = new URL('./', import.meta.url);
const output = new URL('./dist/', root);
await rm(output, { recursive: true, force: true });
await mkdir(new URL('assets/', output), { recursive: true });
for (const name of ['index.html', 'support.html', 'privacy.html', 'compare.html', 'memnoter-vs-anki.html', 'styles.css', 'demo.js', 'changelog-navigation.js', 'robots.txt', 'sitemap.xml']) {
  await cp(new URL(name, root), new URL(name, output));
}
for (const name of ['modak.woff2', 'modak-LICENSE.txt', 'octicons-LICENSE.txt', 'caveat.woff2', 'caveat-LICENSE.txt']) {
  await cp(new URL(`vendor/${name}`, root), new URL(`assets/${name}`, output));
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
const { releases, incomplete } = await listPublishedReleases(fetchReleases, release);
const complete = latestCompleteRelease([release, ...releases]);
if (!complete) throw new Error('No published release has all four desktop installers');
const { tag, installers } = complete;
for (const name of ['index.html', 'download.html']) {
  let html = await readFile(new URL(name, root), 'utf8');
  for (const [platform, url] of Object.entries(installers)) {
    html = html.replaceAll(`{{${platform}}}`, url);
  }
  html = html.replaceAll('{{version}}', tag.slice(1));
  await writeFile(new URL(name, output), html);
}
const changelog = await readFile(new URL('changelog.html', root), 'utf8');
const olderReleases = incomplete
  ? '<p class="prose release"><a href="https://github.com/princhman/memnoter/releases">See older release notes on GitHub</a></p>'
  : '';
await writeFile(new URL('changelog.html', output), changelog
  .replace('{{published}}', releases[0].published_at)
  .replace('{{older-releases}}', olderReleases)
  .replace('{{releases}}', () => renderChangelog(releases)));
console.log(`Built ${tag} → ${fileURLToPath(output)}`);
