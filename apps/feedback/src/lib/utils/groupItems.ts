import type { Item } from "./types";

// Linear status types. Triage, cancelled and duplicate never reach the browser.
const GROUPS = [
  { name: "Planned", statuses: ["backlog", "unstarted", "planned"] },
  { name: "In progress", statuses: ["started", "paused"] },
  { name: "Done", statuses: ["completed"] },
];

export const groupItems = (items: Item[]) =>
  GROUPS.map(({ name, statuses }) => ({
    name,
    items: items
      .filter((item) => statuses.includes(item.status))
      .toSorted((a, b) => b.votes - a.votes || a.title.localeCompare(b.title)),
  })).filter((group) => group.items.length > 0);
