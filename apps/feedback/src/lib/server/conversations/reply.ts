// A reply written in the app or on the board, filed into its thread once.
import type { Config } from "../config";
import { RequestError } from "../http";
import { isUuid } from "../identity";
import type { Linear } from "../linear/request";
import type { DeviceStore } from "./store";
import { answerExists, answerId, fileAnswer, type Conversation } from "./view";

export const MAX_REPLY_FILES = 5;

function parseReply(body: Record<string, unknown>) {
  if (!isUuid(body.id)) throw new RequestError(400, "The reply is missing its id.");
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const listed = body.files ?? [];
  if (!Array.isArray(listed) || !listed.every(isUuid)) throw new RequestError(400, "The attached files could not be read.");
  const files = [...new Set(listed.map((id: string) => id.toLowerCase()))];
  if (files.length > MAX_REPLY_FILES) throw new RequestError(400, `Attach at most ${MAX_REPLY_FILES} files to a reply.`);
  if (!text && !files.length) throw new RequestError(400, "Write a message first.");
  if (text.length > 5000) throw new RequestError(400, "Keep the message under 5000 characters.");
  return { id: body.id.toLowerCase(), text, files };
}

export async function sendAnswer(
  { config, linear, store }: { config: Config; linear: Linear; store: DeviceStore },
  { conversation, device, opening }: { conversation: Conversation; device: string; opening: string },
  body: Record<string, unknown>,
  admit: (threadId: string) => Promise<boolean>,
) {
  const reply = parseReply(body);
  const id = answerId(config, conversation.threadId, reply.id);
  // A retry finds it, and is not counted again.
  if (await answerExists(linear, id)) return;

  const files = reply.files.length ? await store.take(conversation.id, device, reply.files, id) : [];
  if (!files) throw new RequestError(400, "One of the files is not there to send. Attach it again.");
  try {
    if (!(await admit(conversation.threadId))) throw new RequestError(429, "That is a lot of replies. Try again in a while.");
    await fileAnswer(linear, conversation, id, { opening, text: reply.text, files });
  } catch (error) {
    if (files.length) await store.giveBack(conversation.id, device, id);
    throw error;
  }
}
