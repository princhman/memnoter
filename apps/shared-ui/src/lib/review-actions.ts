import { createStore } from "@tanstack/react-store";

// What the toolbar offers while a review is open: taking back and redoing
// grades in this session.
export type ReviewActions = {
  sectionTitle?: string;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
};

export const reviewActionsStore = createStore<ReviewActions | null>(null);
