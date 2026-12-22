import type { ReviewSource } from "./card-state";

type StudySession = { source: ReviewSource; title: string };
const sessions = new Map<string, StudySession>();
let nextId = 0;

// Keep potentially thousands of IDs out of route search and browser history.
export function stageCardStudy(cardIds: string[], moduleId?: string) {
  return stageStudy({ moduleId, selection: { cardIds } }, "Study selection");
}

export function stageStudy(source: ReviewSource, title: string) {
  const id = String(++nextId);
  sessions.set(id, { source, title });
  if (sessions.size > 8) sessions.delete(sessions.keys().next().value!);
  return id;
}

export function cardStudySource(id: string | undefined) {
  return id ? sessions.get(id)?.source : undefined;
}


export function cardStudyTitle(id: string | undefined) {
  return id ? sessions.get(id)?.title : undefined;
}
