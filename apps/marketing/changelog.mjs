import MarkdownIt from './vendor/markdown-it.mjs';

export const releasesUrl = 'https://api.github.com/repos/princhman/memnoter/releases';

export async function listPublishedReleases(fetchReleases, latest) {
  const releases = new Map(latest ? [[latest.tag_name, latest]] : []);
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

const markdown = new MarkdownIt({ html: false, linkify: true });
const { escapeHtml } = markdown.utils;
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });
const downloadFooter = /(?:^|\r?\n)See the assets below to download and install this version\.\s*$/;
const issueNumbers = /\s*\(\d+(?:,\s*\d+)*\)/g;

function renderNotes(body, tag) {
  const notes = (body ?? '').replace(downloadFooter, '').trim();
  const firstLine = notes.split(/\r?\n/, 1)[0];
  const source = firstLine === `Memnoter ${tag}` ? notes.slice(firstLine.length).trimStart() : notes;
  const tokens = markdown.parse(source, {});
  const headingLevels = tokens.filter(({ type }) => type === 'heading_open').map(({ tag }) => Number(tag[1]));
  const firstHeadingLevel = Math.min(...headingLevels);

  for (const token of tokens) {
    if (token.type === 'heading_open' || token.type === 'heading_close') {
      token.tag = `h${Math.min(6, Number(token.tag[1]) - firstHeadingLevel + 3)}`;
    }
    let inLink = false;
    for (const child of token.children ?? []) {
      if (child.type === 'link_open') inLink = true;
      if (child.type === 'link_close') inLink = false;
      if (child.type === 'text' && !inLink) child.content = child.content.replace(issueNumbers, '');
    }
  }
  return markdown.renderer.render(tokens, markdown.options, {});
}

export function renderChangelog(releases) {
  return releases.map(({ tag_name, published_at, body }) => {
    const version = escapeHtml(`v${tag_name.replace(/^v/, '')}`);
    const date = escapeHtml(published_at.slice(0, 10));
    return `<article class="release" aria-labelledby="${version}">
      <header class="release-heading">
        <h2 id="${version}">${version}</h2>
        <time datetime="${date}">${dateFormat.format(new Date(published_at))}</time>
      </header>
      <div class="prose release-notes">
        ${renderNotes(body, tag_name).trimEnd()}
      </div>
    </article>`;
  }).join('\n    ');
}
