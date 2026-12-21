import type { ReviewSource } from "./card-state";

const sessions = new Map<string, ReviewSource>();
let nextId = 0;

// Keep potentially thousands of IDs out of route search and browser history.
export function stageCardStudy(cardIds: string[], moduleId?: string) {
  const id = String(++nextId);
  sessions.set(id, { moduleId, selection: { cardIds } });
  if (sessions.size > 8) sessions.delete(sessions.keys().next().value!);
  return id;
}

export function cardStudySource(id: string | undefined) {
  return id ? sessions.get(id) : undefined;
}
