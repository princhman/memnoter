import type { CardFlag, StudySelection } from "./card-state";

const studyMoreEvent = "memnoter:study-more";
export const studyMoreLabel = "Study more";

export function requestStudyMore(moduleId?: string) {
  window.dispatchEvent(new CustomEvent(studyMoreEvent, { detail: { moduleId } }));
}

export function onStudyMoreRequest(open: (request: { moduleId?: string }) => void) {
  const listener = (event: Event) => open((event as CustomEvent<{ moduleId?: string }>).detail);
  window.addEventListener(studyMoreEvent, listener);
  return () => window.removeEventListener(studyMoreEvent, listener);
}

export type StudyMoreChoice = {
  label: string;
  unavailable: string;
  selection?: StudySelection;
  extraNew?: number;
  reschedule?: boolean;
};

export function studyMoreChoices(newCount: number, ahead: number, forgotten: number, tag: string, flag: CardFlag, reschedule: boolean) {
  return {
    new: {
      label: "More new cards today",
      extraNew: newCount,
      reschedule: true,
      unavailable: newCount ? "No new cards held by this scope’s limit" : "Enter a number from 1 to 9,999",
    },
    ahead: {
      label: "Review ahead",
      selection: ahead ? { dueAheadDays: ahead } : undefined,
      reschedule,
      unavailable: ahead ? "No reviews due in that range" : "Enter a number from 1 to 365",
    },
    forgotten: {
      label: "Recently forgotten",
      selection: forgotten ? { forgottenDays: forgotten } : undefined,
      unavailable: forgotten ? "No forgotten cards in that range" : "Enter a number from 1 to 365",
    },
    tag: {
      label: "Study by tag",
      selection: tag ? { tag: [tag] } : undefined,
      unavailable: tag ? "No available cards with this tag" : "Choose a tag",
    },
    flag: {
      label: "Study by flag",
      selection: { flag },
      unavailable: "No available cards with this flag",
    },
    random: {
      label: "Everything in random order",
      selection: { random: true },
      unavailable: "No available cards in this scope",
    },
  } satisfies Record<string, StudyMoreChoice>;
}
