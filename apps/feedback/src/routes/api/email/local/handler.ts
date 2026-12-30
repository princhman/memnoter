import { json } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { receive } from "$lib/server/replies/inbound";
import { localConversations, localWorkspace, postTestMail } from "$lib/server/replies/queue";
import type { RequestHandler } from "$lib/server/request";

// Local development only, standing in for Cloudflare's email routing. A Worker
// never answers here, and EMAIL_TEST_URL can only point at this machine.
export const POST: RequestHandler = async ({ request, url, platform }) => {
  const config = getConfig();
  if (!config.testMailUrl || (platform && "env" in platform)) return new Response("Not found", { status: 404 });
  const raw = new Uint8Array(await request.arrayBuffer());
  const headers = new Headers();
  const [head] = new TextDecoder().decode(raw).split(/\r?\n\r?\n/);
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim().replace(/[^\x20-\x7e]/g, "?"));
  }
  const to = url.searchParams.get("to") ?? "";
  const from = url.searchParams.get("from") ?? "";
  let rejected: string | null = null;
  const workspace = await localWorkspace(config);
  await receive(
    {
      from,
      to,
      headers,
      raw,
      forward: (mailbox) => postTestMail(config, { to: mailbox, forwarded: true, from, subject: headers.get("subject"), text: new TextDecoder().decode(raw) }),
      setReject: (reason) => (rejected = reason),
    },
    { config, connect: async () => workspace, conversations: localConversations },
  );
  return json({ rejected });
};
