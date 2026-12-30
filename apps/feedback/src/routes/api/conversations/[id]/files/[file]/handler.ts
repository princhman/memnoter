import { json } from "$lib/server/request";
import { accountHandler } from "$lib/server/conversations/account-api";
import { conversationOf, fetchUploadFor } from "$lib/server/conversations/api";
import { serveFile } from "$lib/server/conversations/serve";
import { receiveFile } from "$lib/server/conversations/upload";
import { RequestError } from "$lib/server/http";
import type { RequestHandler } from "$lib/server/request";

export const GET: RequestHandler = accountHandler("READ_LIMITER", async (event, reader) => {
  const conversation = await conversationOf(reader, event.params.id!);
  const file = conversation.entries.flatMap((entry) => entry.files).find((candidate) => candidate.id === event.params.file);
  if (!file) throw new RequestError(404, "That file is not there.");
  const response = await serveFile(file, event.request, await fetchUploadFor(event, reader.config));
  // Only the board's own pages may show it.
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return response;
});

// A file for a reply. Here the last part of the path is the page's own id for it.
export const PUT: RequestHandler = accountHandler("WRITE_LIMITER", async (event, reader) => {
  const { id } = await conversationOf(reader, event.params.id!);
  await receiveFile(reader, { conversation: id, device: reader.device }, {
    fileId: event.params.file!,
    name: event.url.searchParams.get("name") ?? "",
    request: event.request,
  });
  return json({ ok: true }, { status: 201 });
});
