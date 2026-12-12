// Keep downloads and release notes current between marketing deployments.
import { listPublishedReleases, renderChangelog } from './changelog.mjs';

const REPO = 'https://github.com/princhman/memnoter';
const TAG = /^v\d+\.\d+\.\d+$/;
const ASSET = /\/releases\/download\/v(\d+\.\d+\.\d+)\/Memnoter_\1_/;

async function latestTag() {
  // The releases/latest page redirects to the tag; unlike the REST API it has
  // no per-IP rate limit that shared Cloudflare egress addresses would hit.
  const response = await fetch(`${REPO}/releases/latest`, {
    redirect: 'manual',
    cf: { cacheTtl: 300, cacheEverything: true },
    signal: AbortSignal.timeout(3000),
  });
  const tag = response.headers.get('location')?.split('/releases/tag/')[1];
  return tag && TAG.test(tag) ? tag : null;
}

async function refreshChangelog(page) {
  try {
    const signal = AbortSignal.timeout(3000);
    const { releases, incomplete } = await listPublishedReleases(async (url) => {
      const response = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json' },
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
      .on('[data-release-history]', { element(node) { node.setInnerContent(history, { html: true }); } })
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
    const type = page.headers.get('content-type') ?? '';
    if (!page.ok || !type.includes('text/html')) return page;
    if (changelog) return refreshHistory ? refreshChangelog(page) : page;
    let tag = null;
    try { tag = await latestTag(); } catch {}
    if (!tag) return page;
    const version = tag.slice(1);
    const rewritten = new HTMLRewriter()
      .on('a[href*="/releases/download/"]', {
        element(link) {
          const href = link.getAttribute('href');
          const match = href.match(ASSET);
          if (match) link.setAttribute('href', href.replace(ASSET, `/releases/download/${tag}/Memnoter_${version}_`));
        },
      })
      .on('[data-version]', { element(node) { node.setInnerContent(version); } })
      .transform(page);
    const response = new Response(rewritten.body, rewritten);
    response.headers.set('cache-control', 'public, max-age=300');
    return response;
  },
};
