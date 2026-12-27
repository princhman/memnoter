import { ChartColumn, Files, HardDrive, Layers, ListTodo, MessageSquare, PenLine } from "lucide-react";
import { isTauri } from "@/lib/backend";

// The tour's words and order, in one place. Each step has one subtitle, written
// to be read aloud, so a recording can later be attached by step id.
// `needs` names the steps that must have run for this one to work after a jump.
const outline = [
  { id: "write", title: "Write", icon: PenLine, steps: [
    { id: "module", title: "New module", needs: [],
      subtitle: "Start with a module, which holds everything for one subject." },
    { id: "headings", title: "Headings and notes", needs: ["module"],
      subtitle: "Write notes as usual, and use headings to keep them organised." },
    { id: "insert", title: "Insert menu", needs: ["headings"],
      subtitle: "Type a slash to insert tables, lists, pictures, maths and more." },
  ] },
  { id: "cards", title: "Cards", icon: Layers, steps: [
    { id: "card", title: "Question and answer", needs: ["insert"],
      subtitle: "Put two colons between a question and its answer, and that line becomes a card." },
    { id: "cloze", title: "Cloze", needs: ["card"],
      subtitle: "Or select a word and hide it, so review asks you to recall it." },
    { id: "group", title: "List cards", needs: ["cloze"],
      subtitle: "A list card reveals its answers one item at a time." },
    { id: "latex", title: "LaTeX", needs: ["group"],
      subtitle: "Write LaTeX between dollar signs, and it turns into a formula." },
    { id: "occlusion", title: "Image occlusion", needs: ["latex"],
      subtitle: "Cover a label on a picture to turn the picture into a card." },
  ] },
  { id: "review", title: "Review", icon: ChartColumn, steps: [
    { id: "review", title: "Review cards", needs: ["occlusion"],
      subtitle: "Review shows each card when it is due. Answer in your head, then check." },
    { id: "grade", title: "Grade your answer", needs: ["review"],
      subtitle: "Say how well you remembered, and that decides when the card comes back." },
    { id: "statistics", title: "Statistics", needs: ["grade"],
      subtitle: "Statistics shows how much you review and how well you remember." },
  ] },
  { id: "materials", title: "Study materials", icon: Files, steps: [
    { id: "files", title: "Files", needs: ["module"],
      subtitle: "Files keeps your PDFs beside your notes, ready to read and quote." },
    { id: "documents", title: "Documents", needs: ["module"],
      subtitle: "A module can also hold Word, PowerPoint and LaTeX documents." },
    { id: "slides", title: "Slides", needs: ["module"],
      subtitle: "Create and edit them without leaving Memnoter." },
    { id: "questions", title: "Questions", needs: ["module"],
      subtitle: "Crop questions out of past papers, and practise them here." },
    { id: "lectures", title: "Lecture recording", needs: ["headings"], desktopOnly: true,
      subtitle: "You can record a lecture from a note, and it is transcribed on this computer." },
  ] },
  { id: "organize", title: "Organize", icon: ListTodo, steps: [
    { id: "todo", title: "Todo", needs: ["headings"],
      subtitle: "Add a todo from a note, and it keeps a link back to where you wrote it." },
    { id: "search", title: "Search and commands", needs: ["headings"],
      subtitle: "Search finds any note or command from one place." },
  ] },
  { id: "ask", title: "Ask", icon: MessageSquare, steps: [
    { id: "agent", title: "Agent chat", needs: ["headings"], desktopOnly: true,
      subtitle: "Turn on agent chat to ask Claude or Codex about your notes, using your own account." },
  ] },
  { id: "data", title: "Your data", icon: HardDrive, steps: [
    { id: "device", title: "On this device", needs: ["headings"],
      subtitle: "Your notes live on this device and work without a connection." },
    { id: "sync", title: "Sync", needs: ["module"],
      subtitle: "Sync is optional and end-to-end encrypted." },
    { id: "backups", title: "Backups", needs: ["module"],
      subtitle: "Memnoter keeps automatic backups that you can restore." },
    { id: "anki", title: "Import from Anki", needs: ["module"],
      subtitle: "Coming from Anki? Import your decks from Settings." },
    { id: "obsidian", title: "Import from Obsidian", needs: ["module"],
      subtitle: "You can also import a folder of Markdown notes, such as an Obsidian vault." },
  ] },
] as const;

export type StepId = typeof outline[number]["steps"][number]["id"];
export type Step = { id: StepId; title: string; subtitle: string; needs: readonly StepId[]; desktopOnly?: boolean };

export const sections = outline.map(({ steps, ...section }) => ({
  ...section,
  steps: (steps as readonly Step[]).filter(step => isTauri() || !step.desktopOnly),
}));
export const steps = sections.flatMap(section => section.steps);

/** The earlier steps to replay, instantly, so that `start` and all later steps work. */
export function replayFor(start: number) {
  const needed = new Set<StepId>(["module"]);
  const add = (id: StepId) => steps.find(step => step.id === id)?.needs.forEach(need => {
    needed.add(need);
    add(need);
  });
  steps.slice(start).forEach(step => add(step.id));
  return needed;
}
