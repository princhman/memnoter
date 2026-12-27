import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { latestCompleteRelease, releaseSite } from './releases.mjs';
import worker from './worker.js';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

function release(day) {
  const tag = `v1.0.${day}`;
  const assets = ['aarch64.dmg', 'x64.dmg', 'x64-setup.exe', 'amd64.AppImage'].map((suffix) => {
    const name = `Memnoter_${day}_${suffix}`;
    return { name, browser_download_url: `${releaseSite}/download/${tag}/${name}`, state: 'uploaded' };
  });
  return { tag_name: tag, published_at: `2026-01-0${day}T00:00:00Z`, body: `**Update ${day}**`, assets };
}

test('a partial rollout keeps links on one complete release until every upload finishes', () => {
  const next = release(2);
  const current = release(1);
  next.assets[3].state = 'starter';
  assert.equal(latestCompleteRelease([next]), null);
  assert.equal(latestCompleteRelease([next, current]).tag, current.tag_name);
  next.assets[3].state = 'uploaded';
  assert.equal(latestCompleteRelease([next, current]).installers.linux, next.assets[3].browser_download_url);
  next.assets[3].browser_download_url = current.assets[3].browser_download_url;
  assert.equal(latestCompleteRelease([next]), null);
});

test('worker refreshes paginated changelog history once and preserves the baked page if the refresh is incomplete or stale', async (t) => {
  const baked = release(2);
  const recent = release(3);
  const older = release(1);
  const original = globalThis.HTMLRewriter;
  t.after(() => { if (original) globalThis.HTMLRewriter = original; else delete globalThis.HTMLRewriter; });
  let history;
  globalThis.HTMLRewriter = class {
    on(selector, handler) {
      assert.equal(selector, '[data-release-history]');
      handler.element({
        getAttribute: () => baked.published_at,
        setInnerContent: (html) => { history = html; },
      });
      return this;
    }
    transform(page) { return page; }
  };
  const firstPage = () => Response.json([recent, baked], { headers: { link: '<https://api.github.com/releases?page=2>; rel="next"' } });
  const api = t.mock.method(globalThis, 'fetch', async (url) => url.searchParams.get('page') === '1'
    ? firstPage()
    : Response.json([baked, older]));
  const env = { ASSETS: { fetch: async () => new Response('static', { headers: { 'content-type': 'text/html' } }) } };
  const request = new Request('https://memnoter.com/changelog');
  await worker.fetch(request, env);
  assert.deepEqual([...history.matchAll(/<h2 id="(v[^"]+)">/g)].map(([, tag]) => tag), [recent.tag_name, baked.tag_name, older.tag_name]);

  history = undefined;
  api.mock.mockImplementation(async () => Response.json([older]));
  assert.equal(await (await worker.fetch(request, env)).text(), 'static');
  assert.equal(history, undefined);
  api.mock.mockImplementation(async (url) => url.searchParams.get('page') === '1'
    ? firstPage()
    : new Response('', { status: 403 }));
  assert.equal(await (await worker.fetch(request, env)).text(), 'static');
  assert.equal(history, undefined);
});

test('worker uses one complete installer release and falls back to baked downloads on API errors', async (t) => {
  const baked = release(1);
  const recent = release(2);
  const original = globalThis.HTMLRewriter;
  t.after(() => { if (original) globalThis.HTMLRewriter = original; else delete globalThis.HTMLRewriter; });
  const links = {};
  globalThis.HTMLRewriter = class {
    on(selector, handler) {
      handler.element({
        getAttribute: () => 'linux',
        setAttribute: (_, value) => { links[selector] = value; },
        setInnerContent: (value) => { links[selector] = value; },
      });
      return this;
    }
    transform(page) { return page; }
  };
  const api = t.mock.method(globalThis, 'fetch', async () => Response.json([recent, baked]));
  const env = { ASSETS: { fetch: async () => new Response('static', { headers: { 'content-type': 'text/html' } }) } };
  recent.assets.pop();
  await worker.fetch(new Request('https://memnoter.com/download'), env);
  assert.deepEqual(links, {
    'a[data-platform]': baked.assets[3].browser_download_url,
    'a[data-release]': `${releaseSite}/tag/${baked.tag_name}`,
    '[data-version]': '1.0.1',
  });
  api.mock.mockImplementation(async () => new Response('', { status: 403 }));
  assert.equal(await (await worker.fetch(new Request('https://memnoter.com/download'), env)).text(), 'static');
});

async function downloadFor(platform, hints) {
  const hero = { href: '/download', querySelector: () => ({}), getBoundingClientRect: () => ({ bottom: 1 }) };
  const header = { closest: () => hero };
  const desk = { querySelector() {}, addEventListener() {} };
  const elements = {
    '[data-demo]': desk, '[data-hero-download]': hero, '[data-header-download]': header,
    '[data-other-downloads]': {}, '[data-platform="linux"]': { href: 'linux.AppImage' },
  };
  runInNewContext(read('demo.js'), {
    document: { querySelector: (selector) => elements[selector] },
    window: { addEventListener() {} },
    navigator: { platform, userAgent: platform, userAgentData: hints && {
      platform: 'Linux', getHighEntropyValues: async () => hints,
    } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(header.href, hero.href);
  return hero.href;
}

test('only offer the x86-64 Linux installer when the reported architecture matches', async () => {
  assert.equal(await downloadFor('Linux aarch64'), '/download');
  assert.equal(await downloadFor('Linux x86_64', { architecture: 'arm', bitness: '64' }), '/download');
  assert.equal(await downloadFor('Linux', { architecture: 'x86', bitness: '32' }), '/download');
  assert.equal(await downloadFor('Linux', { architecture: 'x86', bitness: '64' }), 'linux.AppImage');
  assert.equal(await downloadFor('Linux x86_64'), 'linux.AppImage');
});
