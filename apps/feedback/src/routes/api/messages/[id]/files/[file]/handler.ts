import { json } from "$lib/server/request";
import { conversationOf, fetchUploadFor, handler } from "$lib/server/conversations/api";
import { serveFile } from "$lib/server/conversations/serve";
import { receiveFile } from "$lib/server/conversations/upload";
import { preflight } from "$lib/server/cors";
import { RequestError } from "$lib/server/http";
import type { RequestHandler } from "$lib/server/request";

export const OPTIONS: RequestHandler = preflight;

export const GET: RequestHandler = handler("READ_LIMITER", async (event, reader) => {
  const conversation = await conversationOf(reader, event.params.id!);
  const file = conversation.entries.flatMap((entry) => entry.files).find((candidate) => candidate.id === event.params.file);
  if (!file) throw new RequestError(404, "That file is not there.");
  return serveFile(file, event.request, await fetchUploadFor(event, reader.config));
});

// A file for a reply. Here the last part of the path is the app's own id for it.
export const PUT: RequestHandler = handler("WRITE_LIMITER", async (event, reader) => {
  const { id } = await conversationOf(reader, event.params.id!);
  await receiveFile(reader, { conversation: id, device: reader.device }, {
    fileId: event.params.file!,
    name: event.url.searchParams.get("name") ?? "",
    request: event.request,
  });
  return json({ ok: true }, { status: 201 });
});
