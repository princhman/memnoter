// What the app and the board are told about conversations. Linear's ids and
// addresses stay behind.
import { RequestError } from "../http";
import type { DeviceStore } from "./store";
import type { Conversation } from "./view";

export const summaries = (conversations: Conversation[], read: Record<string, string>) =>
  conversations.map(({ id, title, status, updatedAt, entries }) => ({
    id,
    title,
    status,
    unread: entries.some((entry) => entry.from === "team" && entry.at > (read[id] ?? "")),
    updatedAt,
  }));

export const detail = ({ id, status, entries }: Conversation, base: string) => ({
  id,
  status,
  entries: entries.map(({ files, ...entry }) => ({
    ...entry,
    files: files.map((file) => ({ name: file.name, type: file.type, url: `${base}/${id}/files/${file.id}` })),
  })),
});

export async function markRead(store: DeviceStore, device: string, { id, updatedAt }: Conversation, at: unknown) {
  const time = typeof at === "string" ? Date.parse(at) : NaN;
  if (Number.isNaN(time)) throw new RequestError(400, "Say how far you have read.");
  // No further than the newest entry, so a wrong clock cannot mark what is yet to come.
  // The entries' times are Linear's, so this server's clock is no measure of them.
  await store.markRead(device, id, new Date(Math.min(time, Date.parse(updatedAt))).toISOString());
}
