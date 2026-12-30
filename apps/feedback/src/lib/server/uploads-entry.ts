// SvelteKit refuses a cross-origin PUT whose Content-Type a form could send, and
// text/plain is one. A reply's file is sent by the app, which is always another
// origin, with a key and no cookie, and its kind is read from its bytes. So for
// that route alone the header is replaced before SvelteKit sees it.
// Free of SvelteKit imports, for the Worker.
const UPLOAD = /^\/api\/messages\/[^/]+\/files\/[^/]+$/;

type Fetch = (request: Request, ...rest: never[]) => Promise<Response>;

export function anyContentType(handle: Fetch): Fetch {
  return (request, ...rest) => {
    if (request.method === "PUT" && UPLOAD.test(new URL(request.url).pathname)) {
      const headers = new Headers(request.headers);
      headers.set("Content-Type", "application/octet-stream");
      request = new Request(request, { headers });
    }
    return handle(request, ...rest);
  };
}
