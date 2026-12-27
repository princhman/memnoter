import { ChartColumn, Files, HardDrive, Layers, ListTodo, MessageSquare, PenLine } from "lucide-react";
import { isTauri } from "@/lib/backend";

// The tour's words and order, in one place. Each step has one subtitle, written
// to be read aloud, so a recording can later be attached by step id.
// `needs` names the steps that must have run for this one to work after a jump.
const outline = [
  { id: "write", title: "Write", icon: PenLine, steps: [
    { id: "module", title: "New module", needs: [],
      subtitle: "Let’s start with a module for biology. It keeps everything for the subject in one place." },
    { id: "headings", title: "Headings and notes", needs: ["module"],
      subtitle: "Give the lecture a title, then add smaller headings for each topic, like cell structure and organelles." },
    { id: "contents", title: "Table of contents", needs: ["headings"],
      subtitle: "The dashes at the side are your table of contents. Hover over them and click a heading to jump to it." },
    { id: "focus", title: "Focus on a section", needs: ["headings"],
      subtitle: "To work on one part, focus on its section. Here’s Organelles on its own, and then the whole note again." },
    { id: "format", title: "Format text", needs: ["headings"],
      subtitle: "Select a key term and make it bold or highlight it, so it stands out." },
    { id: "insert", title: "Insert menu", needs: ["headings"],
      subtitle: "Type a slash to add a table or any other block. This table matches each part of the cell with its job." },
    { id: "code", title: "Code blocks", needs: ["headings"],
      subtitle: "The same menu adds code blocks too." },
    { id: "image", title: "Images", needs: ["headings"],
      subtitle: "Paste a diagram straight into your notes." },
    { id: "latex", title: "LaTeX", needs: ["headings"],
      subtitle: "For a formula, press the math shortcut and type it in. Memnoter typesets it for you." },
  ] },
  { id: "cards", title: "Cards", icon: Layers, steps: [
    { id: "card", title: "Question and answer", needs: ["headings"],
      subtitle: "Write a question, two colons, then the answer, and it becomes a flashcard." },
    { id: "cloze", title: "Cloze", needs: ["card"],
      subtitle: "For a fill-in-the-blank card, select a word and choose Cloze." },
    { id: "group", title: "List cards", needs: ["cloze"],
      subtitle: "For steps in order, like the stages of cell division, use a list card with one stage per line." },
    { id: "occlusion", title: "Image occlusion", needs: ["image"],
      subtitle: "On a diagram, cover a label. When you review, you name what’s hidden." },
  ] },
  { id: "review", title: "Review", icon: ChartColumn, steps: [
    { id: "review", title: "Review cards", needs: ["occlusion"],
      subtitle: "When cards are due, press Review on your note. Think of the answer, then press Space to check." },
    { id: "grade", title: "Grade your answer", needs: ["review"],
      subtitle: "Then say how it went. The harder it was, the sooner you’ll see the card again." },
    { id: "studyMore", title: "Study more", needs: ["grade"],
      subtitle: "Finished for today and want more? Study more takes you through all your cards again, in random order." },
    { id: "practiceSection", title: "Practise one section", needs: ["grade"],
      subtitle: "You can also practise a single section, like Organelles." },
    { id: "statistics", title: "Statistics", needs: ["grade"],
      subtitle: "Statistics shows how many cards you reviewed today and how long it took." },
  ] },
  { id: "materials", title: "Study materials", icon: Files, steps: [
    { id: "files", title: "Files", needs: ["module"],
      subtitle: "Your PDFs live in Files. Let’s open the biology handout and find the line about the cell membrane." },
    { id: "quotePdf", title: "Quote text from a PDF", needs: ["files", "headings"], desktopOnly: true,
      subtitle: "Select it and choose Quote text. The quote goes into your note and links back to the page." },
    { id: "documents", title: "Documents", needs: ["module"],
      subtitle: "Word documents live here too, like these notes from the microscope lab." },
    { id: "slides", title: "Slides", needs: ["module"],
      subtitle: "So do PowerPoint slides, and Markdown and LaTeX files. Use the arrows to move through the slides." },
    { id: "questions", title: "Questions", needs: ["module"],
      subtitle: "From a past paper, drag around a question to crop it. It’s saved under Questions, ready to practise." },
    { id: "lectures", title: "Lecture recording", needs: ["headings"], desktopOnly: true,
      subtitle: "Turn on lecture recording in Labs, and you can record a lecture right from your note." },
  ] },
  { id: "organize", title: "Organize", icon: ListTodo, steps: [
    { id: "todo", title: "Todo", needs: ["headings"],
      subtitle: "Add a todo, like sketching a cell from memory. It links back to this note." },
    { id: "search", title: "Search and commands", needs: ["headings"],
      subtitle: "Press Command K and type “cell” to find your biology notes. It finds commands too." },
    { id: "shortcuts", title: "Keyboard shortcuts", needs: ["module"], desktopOnly: true,
      subtitle: "Press the question mark key to see every keyboard shortcut." },
  ] },
  { id: "ask", title: "Ask", icon: MessageSquare, steps: [
    { id: "agent", title: "Agent chat", needs: ["headings"], desktopOnly: true,
      subtitle: "Chat is optional, and you turn it on in Labs. Then ask Claude or Codex about your notes, for example to quiz you." },
  ] },
  { id: "data", title: "Your data", icon: HardDrive, steps: [
    { id: "device", title: "On this device", needs: ["headings"],
      subtitle: "Your notes are saved on this device, so you can study offline." },
    { id: "sync", title: "Sync", needs: ["module"],
      subtitle: "Studying on more than one device? Turn on sync in Settings." },
    { id: "backups", title: "Backups", needs: ["module"], desktopOnly: true,
      subtitle: "Memnoter also keeps backups on this device, in case you need an earlier copy." },
    { id: "anki", title: "Import from Anki", needs: ["module"],
      subtitle: "Coming from Anki? Bring your decks over with Import cards in Settings." },
    { id: "obsidian", title: "Import from Obsidian", needs: ["module"],
      subtitle: "Coming from Obsidian? Choose Import folder in the Add module menu." },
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
