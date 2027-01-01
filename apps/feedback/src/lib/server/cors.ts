// What the apps call from their own origins. No cookies are involved, so any origin
// may ask. One policy for all of it: a header missing from one path would break it.
export const APP_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  // A wildcard here would not cover Authorization.
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Memnoter-Account",
  "Access-Control-Max-Age": "86400",
};

export const preflight = () => new Response(null, { status: 204, headers: APP_CORS });

/** The CORS headers for a path, if the apps call it. */
export const corsFor = (pathname: string): Record<string, string> =>
  /^\/api\/(feedback|feedback\/[^/]+\/video|messages(\/.*)?)$/.test(pathname) ? APP_CORS : {};
