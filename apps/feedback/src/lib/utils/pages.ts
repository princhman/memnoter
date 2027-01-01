// What the pages show. The server sends the first page's answers along with it,
// and every answer is kept while the tab is open, so a page seen before is shown
// at once and brought up to date behind it.
import { api } from "./api";
import type { Conversation, Summary } from "./conversations";

export const SESSION = "/api/session";
export const BOARD = "/api/board";
export const LIST = "/api/conversations";
export type List = { conversations: Summary[]; threads: Conversation[] };

const asked = new Map<string, Promise<unknown>>();
const kept = new Map<string, unknown>();
let reader = 0;

export const last = <Result>(path: string) => kept.get(path) as Result | undefined;

export function keep(path: string, value: unknown) {
  kept.set(path, value);
  // The list comes with every conversation in it, so opening one does not wait.
  if (path === LIST) for (const thread of (value as List).threads) kept.set(`${LIST}/${thread.id}`, thread);
}

/** Asks before the page that needs it is there. Its first `read` takes this answer. */
export function ask(path: string) {
  if (asked.has(path)) return;
  const answer = api(path);
  // Whoever reads it is told. Nobody may.
  answer.catch(() => {});
  asked.set(path, answer);
}

export async function read<Result>(path: string): Promise<Result> {
  const by = reader;
  ask(path);
  const answer = asked.get(path)!;
  asked.delete(path);
  const value = (await answer) as Result;
  if (by === reader) keep(path, value);
  return value;
}

/** Takes the answers the server sent with the page. */
export function receive(answers: Record<string, unknown>) {
  for (const [path, value] of Object.entries(answers)) {
    keep(path, value);
    asked.set(path, Promise.resolve(value));
  }
}

/** Someone else may be signed in now. */
export function forget() {
  reader++;
  asked.clear();
  kept.clear();
}

export const isConversations = (path: string) => /^\/conversations(\/|$)/.test(path);
export const apiPath = (path: string) => (isConversations(path) ? "/api" + path.replace(/\/$/, "") : BOARD);
export const isConversationDetail = (path: string) => isConversations(path) && apiPath(path) !== LIST;
