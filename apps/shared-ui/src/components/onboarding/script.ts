import { ChartColumn, Files, HardDrive, Layers, ListTodo, MessageSquare, PenLine } from "lucide-react";
import { isTauri } from "@/lib/backend";

// The tour's words and order, in one place. Each step has one subtitle, written
// to be read aloud, so a recording can later be attached by step id.
// `needs` names the steps that must have run for this one to work after a jump.
const outline = [
  { id: "write", title: "Write", icon: PenLine, steps: [
    { id: "module", title: "New module", needs: [],
      subtitle: "Let’s make a module for biology so you have one place for your lecture notes." },
    { id: "headings", title: "Headings and notes", needs: ["module"],
      subtitle: "Give the lecture a title, then use smaller headings for topics like cell structure and organelles." },
    { id: "contents", title: "Table of contents", needs: ["headings"],
      subtitle: "Hover over the dashes beside your note, then click a heading to jump to that section." },
    { id: "focus", title: "Focus on a section", needs: ["headings"],
      subtitle: "Let’s focus on organelles for a moment, then bring the rest of the note back." },
    { id: "format", title: "Format text", needs: ["headings"],
      subtitle: "To make a key term stand out, select it, make it bold and highlight it." },
    { id: "insert", title: "Insert menu", needs: ["headings"],
      subtitle: "Type a slash and choose Table. Let’s match each part of the cell with its job." },
    { id: "code", title: "Code blocks", needs: ["headings"],
      subtitle: "The same menu lets you add a block of code right in your notes." },
    { id: "image", title: "Images", needs: ["headings"],
      subtitle: "Now let’s paste a diagram beside the notes on organelles." },
  ] },
  { id: "cards", title: "Cards", icon: Layers, steps: [
    { id: "card", title: "Question and answer", needs: ["headings"],
      subtitle: "What do mitochondria do? Type two colons before the answer to turn that question into a flashcard." },
    { id: "cloze", title: "Cloze", needs: ["card"],
      subtitle: "For a fill-in-the-blank card, select the word you want to remember and choose Cloze." },
    { id: "group", title: "List cards", needs: ["cloze"],
      subtitle: "For something that happens in stages, like cell division, try a list card. Give each stage its own line." },
    { id: "latex", title: "LaTeX", needs: ["group"],
      subtitle: "To show how you worked out the magnification, put a dollar sign before and after your formula." },
    { id: "occlusion", title: "Image occlusion", needs: ["latex"],
      subtitle: "Remember that cell diagram? Cover the label so you can test yourself on the name." },
    { id: "browseCards", title: "Browse cards", needs: ["card"],
      subtitle: "Let’s search for mitochondria in Cards and take a closer look at the answer." },
  ] },
  { id: "review", title: "Review", icon: ChartColumn, steps: [
    { id: "review", title: "Review cards", needs: ["occlusion"],
      subtitle: "Now it’s your turn. Think of your answer, then press the space bar to check." },
    { id: "grade", title: "Grade your answer", needs: ["review"],
      subtitle: "How well did you remember it? Your rating helps Memnoter decide when to show that card again." },
    { id: "studyMore", title: "Study more", needs: ["grade"],
      subtitle: "Want a little more practice? Choose Study more to try the cards in random order." },
    { id: "practiceSection", title: "Practise one section", needs: ["grade"],
      subtitle: "Or pick a heading like Organelles to practise just the cards from that section." },
    { id: "statistics", title: "Statistics", needs: ["grade"],
      subtitle: "In Statistics, you’ll see how many reviews you did today and how long they took." },
  ] },
  { id: "materials", title: "Study materials", icon: Files, steps: [
    { id: "files", title: "Files", needs: ["module"],
      subtitle: "Let’s open the biology handout in Files and find the line about the cell membrane." },
    { id: "quotePdf", title: "Quote text from a PDF", needs: ["files", "headings"], desktopOnly: true,
      subtitle: "Select that line and choose Quote text. The quote in your note links back to the page." },
    { id: "documents", title: "Documents", needs: ["module"],
      subtitle: "Your module can hold Word documents too, like these notes from the microscope lab." },
    { id: "slides", title: "Slides", needs: ["module"],
      subtitle: "Open a PowerPoint presentation and use the arrows to go through the slides at your own pace." },
    { id: "questions", title: "Questions", needs: ["module"],
      subtitle: "When you crop a question from a past paper, it shows up here for practice." },
    { id: "lectures", title: "Lecture recording", needs: ["headings"], desktopOnly: true,
      subtitle: "With lecture recording turned on, you can start a recording right from your note." },
  ] },
  { id: "organize", title: "Organize", icon: ListTodo, steps: [
    { id: "todo", title: "Todo", needs: ["headings"],
      subtitle: "Let’s add a task to sketch a cell from memory. It links back to this note." },
    { id: "search", title: "Search and commands", needs: ["headings"],
      subtitle: "Try typing “cell” to find your biology module. The same search box also finds commands." },
    { id: "shortcuts", title: "Keyboard shortcuts", needs: ["module"], desktopOnly: true,
      subtitle: "Looking for a keyboard shortcut? Press the question mark key to see the list." },
  ] },
  { id: "ask", title: "Ask", icon: MessageSquare, steps: [
    { id: "agent", title: "Agent chat", needs: ["headings"], desktopOnly: true,
      subtitle: "Open chat beside your notes to ask Claude or Codex about what you’re studying." },
  ] },
  { id: "data", title: "Your data", icon: HardDrive, steps: [
    { id: "device", title: "On this device", needs: ["headings"],
      subtitle: "Memnoter saves your notes on this device, so you can keep studying offline." },
    { id: "sync", title: "Sync", needs: ["module"],
      subtitle: "If you study on more than one device, you can turn on sync in Settings." },
    { id: "backups", title: "Backups", needs: ["module"], desktopOnly: true,
      subtitle: "If you ever need an earlier copy of your notes, check the backups on this device." },
    { id: "anki", title: "Import from Anki", needs: ["module"],
      subtitle: "Already have flashcards in Anki? Look for Import cards in Settings to bring your decks over." },
    { id: "obsidian", title: "Import from Obsidian", needs: ["module"],
      subtitle: "For notes from Obsidian, open the Add module menu and choose Import folder." },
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
