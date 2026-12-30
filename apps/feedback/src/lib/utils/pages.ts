// What the pages show, asked for early and kept while the tab is open, so moving
// between them does not wait for the server twice.
import { api } from "./api";

const FRESH_MS = 10_000;
const asked = new Map<string, { at: number; answer: Promise<unknown> }>();
const kept = new Map<string, unknown>();

/** Asks before the page that needs it is there. Its first `read` takes this answer. */
export function ask(path: string) {
  const earlier = asked.get(path);
  if (earlier && Date.now() - earlier.at < FRESH_MS) return;
  const answer = api(path);
  // Whoever reads it is told. Nobody may.
  answer.catch(() => {});
  asked.set(path, { at: Date.now(), answer });
}

export async function read<Result>(path: string): Promise<Result> {
  ask(path);
  const { answer } = asked.get(path)!;
  asked.delete(path);
  return (await answer) as Result;
}

export const last = <Result>(path: string) => kept.get(path) as Result | undefined;
export const keep = (path: string, value: unknown) => void kept.set(path, value);

/** Someone else may be signed in now. */
export function forget() {
  asked.clear();
  kept.clear();
}

export const isConversations = (path: string) => /^\/conversations(\/|$)/.test(path);
export const apiPath = (path: string) => (isConversations(path) ? "/api" + path.replace(/\/$/, "") : "/api/board");
