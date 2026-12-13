// Requests for saved images and PDFs are served from the app's core worker.
// The service worker neither opens the database nor caches its contents.
const route = new URL("__memnoter_files/files/", self.registration.scope);
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== route.origin || !url.pathname.startsWith(route.pathname)) return;
  event.respondWith(serveFile(event, url));
});

async function serveFile(event, url) {
  const missing = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (event.request.method !== "GET" || event.request.mode === "navigate" || !event.clientId) return missing();
  let id;
  try { id = decodeURIComponent(url.pathname.slice(route.pathname.length)); }
  catch { return missing(); }
  if (!id || id === "." || id === ".." || /[/\\\u0000]/.test(id)) return missing();
  const source = await self.clients.get(event.clientId);
  // A worker may make the request on behalf of the tab, for example for PDF.js.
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
