import { listPublishedReleases, renderChangelog } from './changelog.mjs';
import { latestCompleteRelease, releaseSite, releasesUrl } from './releases.mjs';

const githubHeaders = { 'User-Agent': 'memnoter-website', Accept: 'application/vnd.github+json' };

async function recentReleases() {
  const response = await fetch(`${releasesUrl}?per_page=10`, {
    headers: githubHeaders,
    cf: { cacheTtl: 300, cacheEverything: true },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  const releases = await response.json();
  return releases.filter((release) => !release.draft && release.published_at)
    .sort((a, b) => b.published_at.localeCompare(a.published_at));
}

async function refreshChangelog(page) {
  try {
    const signal = AbortSignal.timeout(3000);
    const { releases, incomplete } = await listPublishedReleases(async (url) => {
      const response = await fetch(url, {
        headers: githubHeaders,
        cf: {
          cacheEverything: true,
          cacheTtlByStatus: { '200': 300, '403': 300, '429': 300, '500-599': 30 },
        },
        signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    });
    if (incomplete || !releases.length) return page;

    const history = renderChangelog(releases);
    const rewritten = new HTMLRewriter()
      .on('[data-release-history]', {
        element(node) {
          if (releases[0].published_at >= node.getAttribute('data-history-since')) {
            node.setInnerContent(history, { html: true });
          }
        },
      })
      .transform(page);
    const response = new Response(rewritten.body, rewritten);
    response.headers.delete('etag');
    response.headers.delete('last-modified');
    response.headers.set('cache-control', 'public, max-age=60');
    return response;
  } catch (error) {
    console.warn(`Could not refresh changelog: ${error.message}`);
    return page;
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const changelog = pathname === '/changelog' || pathname === '/changelog.html';
    const refreshHistory = changelog && request.method === 'GET';
    // Use the full template even when a browser has cached the static fallback.
    const page = await env.ASSETS.fetch(refreshHistory ? new Request(request.url) : request);
    if (!page.ok || !page.headers.get('content-type')?.includes('text/html')) return page;
    if (changelog) return refreshHistory ? refreshChangelog(page) : page;

    let releases;
    try { releases = await recentReleases(); } catch { return page; }
    const release = latestCompleteRelease(releases);
    if (!release) return page;
    const { tag, installers } = release;
    const rewritten = new HTMLRewriter()
      .on('a[data-platform]', {
        element(link) {
          const url = installers[link.getAttribute('data-platform')];
          if (url) link.setAttribute('href', url);
        },
      })
      .on('a[data-release]', { element(link) { link.setAttribute('href', `${releaseSite}/tag/${tag}`); } })
      .on('[data-version]', { element(node) { node.setInnerContent(tag.slice(1)); } })
      .transform(page);
    const response = new Response(rewritten.body, rewritten);
    response.headers.set('cache-control', 'public, max-age=300');
    return response;
  },
};
