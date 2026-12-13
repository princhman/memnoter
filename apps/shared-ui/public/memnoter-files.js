// Saved images are served by the app's core worker. Only public app assets
// go in Cache Storage; notes and synced files stay in the core's OPFS volume.
const scope = new URL(self.registration.scope);
const route = new URL("__memnoter_files/files/", scope);
const index = new URL("index.html", scope);
const assets = new URL("assets/", scope);
const pdfAssets = new URL("pdfjs/", scope);
try { importScripts(new URL("memnoter-app-shell.js", scope).href); } catch { /* Development server. */ }
const appShell = self.memnoterAppShell;
const cachePrefix = `memnoter-web:${scope.href}:`;
const cacheName = appShell && cachePrefix + appShell.version;

self.addEventListener("install", event => event.waitUntil((async () => {
  if (cacheName) {
    try {
      const cache = await caches.open(cacheName);
      await cache.addAll([scope.href, ...appShell.assets.map(path => new URL(path, scope).href)]);
    } catch (error) {
      console.warn("Could not cache Memnoter for offline use:", error);
    }
  }
  await self.skipWaiting();
})()));
self.addEventListener("activate", event => event.waitUntil((async () => {
  await self.clients.claim();
  if (!cacheName) return;
  const previous = (await caches.keys()).filter(key => key.startsWith(cachePrefix) && key !== cacheName);
  await Promise.all(previous.slice(0, -1).map(key => caches.delete(key)));
})()));

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin) return;
  if (url.pathname.startsWith(route.pathname)) {
    event.respondWith(serveFile(event, url));
    return;
  }
  if (!cacheName || event.request.method !== "GET") return;
  if (event.request.mode === "navigate" && (url.pathname === scope.pathname || url.pathname === index.pathname)) {
    event.respondWith(serveApp(event.request));
  } else if (event.request.mode !== "navigate" && (
    url.pathname.startsWith(assets.pathname) || url.pathname.startsWith(pdfAssets.pathname)
  )) {
    const served = serveAsset(event.request);
    event.respondWith(served.then(({ response }) => response));
    event.waitUntil(served.then(({ stored }) => stored));
  }
});

async function serveApp(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(scope.href);
    if (cached) return cached;
    throw error;
  }
}

async function serveAsset(request) {
  const cache = await caches.open(cacheName).catch(() => null);
  // Precache requests and browser module requests can send different Origin
  // headers. These same-origin public assets have identical bytes.
  const cached = await cache?.match(request, { ignoreVary: true });
  if (cached) return { response: cached };
  const response = await fetch(request);
  const stored = response.ok && !response.headers.get("Content-Type")?.includes("text/html")
    ? cache?.put(request, response.clone()).catch(error => console.warn("Could not cache Memnoter asset:", error))
    : undefined;
  return { response, stored };
}

async function serveFile(event, url) {
  const missing = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (event.request.method !== "GET" || event.request.mode === "navigate" || !event.clientId) return missing();
  let id;
  try { id = decodeURIComponent(url.pathname.slice(route.pathname.length)); }
  catch { return missing(); }
  if (!id || id === "." || id === ".." || /[/\\\u0000]/.test(id)) return missing();
  const source = await self.clients.get(event.clientId);
  // A worker may request an asset on behalf of the tab.
  const client = source?.type === "window" ? source : (await self.clients.matchAll({ type: "window" }))[0];
  if (!client) return missing();
  const bytes = await readFromClient(client, `files/${id}`);
  if (!bytes) return missing();
  return new Response(bytes, { headers: {
    "Content-Type": fileType(bytes),
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  } });
}

function readFromClient(client, path) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = bytes => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(bytes instanceof Uint8Array ? bytes : null);
    };
    const timer = setTimeout(() => finish(null), 30000);
    channel.port1.onmessage = event => finish(event.data);
    try { client.postMessage({ type: "memnoter-file", path }, [channel.port2]); }
    catch { finish(null); }
  });
}

function fileType(bytes) {
  const matches = (...signature) => signature.every((byte, index) => byte === bytes[index]);
  if (matches(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
  if (matches(255, 216, 255)) return "image/jpeg";
  if (matches(71, 73, 70, 56)) return "image/gif";
  if (matches(82, 73, 70, 70) && [87, 69, 66, 80].every((byte, index) => byte === bytes[index + 8])) return "image/webp";
  if (matches(37, 80, 68, 70, 45)) return "application/pdf";
  return "application/octet-stream";
}
