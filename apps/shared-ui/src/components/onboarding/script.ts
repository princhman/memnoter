import { ChartColumn, Files, HardDrive, Layers, ListTodo, MessageSquare, PenLine } from "lucide-react";
import { isTauri } from "@/lib/backend";

// The tour's words and order, in one place. Each step has one subtitle, written
// to be read aloud, so a recording can later be attached by step id.
// `needs` names the steps that must have run for this one to work after a jump.
const outline = [
  { id: "write", title: "Write", icon: PenLine, steps: [
    { id: "module", title: "New module", needs: [],
      subtitle: "Let’s make a module for biology, so you have one place for your notes." },
    { id: "headings", title: "Headings and notes", needs: ["module"],
      subtitle: "Give the section a title, then use smaller headings for topics like cell structure and organelles." },
    { id: "contents", title: "Table of contents", needs: ["headings"],
      subtitle: "Hover over the dashes beside your note, then click a heading to jump to that section." },
    { id: "focus", title: "Focus on a section", needs: ["headings"],
      subtitle: "Let’s focus on Organelles for a moment, then bring the rest of the note back." },
    { id: "format", title: "Format text", needs: ["headings"],
      subtitle: "To make a key term stand out, select it, make it bold or highlighted." },
    { id: "insert", title: "Insert menu", needs: ["headings"],
      subtitle: "Type a slash and choose Table or any other block. Let’s match each part of the cell with its job." },
    { id: "code", title: "Code blocks", needs: ["headings"],
      subtitle: "The same menu lets you add a block of code right into your note." },
    { id: "image", title: "Images", needs: ["headings"],
      subtitle: "Now, let’s paste a diagram beside your notes on Organelles." },
    { id: "latex", title: "LaTeX", needs: ["headings"],
      subtitle: "For a formula, press the shortcut and type it in using LaTeX." },
  ] },
  { id: "cards", title: "Cards", icon: Layers, steps: [
    { id: "card", title: "Question and answer", needs: ["headings"],
      subtitle: "Type two colons before the answer to turn that question into a flashcard." },
    { id: "cloze", title: "Cloze", needs: ["card"],
      subtitle: "For a fill-in-the-blank card, select the word you want to remember and choose Cloze." },
    { id: "group", title: "List cards", needs: ["cloze"],
      subtitle: "For something that happens in stages, like cell division, try a list card. Give each stage its own line." },
    { id: "occlusion", title: "Image occlusion", needs: ["image"],
      subtitle: "Remember the cell diagram? Cover the label so you can test yourself on the name." },
  ] },
  { id: "review", title: "Review", icon: ChartColumn, steps: [
    { id: "review", title: "Review cards", needs: ["occlusion"],
      subtitle: "When cards are due, press Review on your note. Think of an answer, then press Space to check." },
    { id: "grade", title: "Grade your answer", needs: ["review"],
      subtitle: "Then say how it went. The harder it was, the sooner you’ll get the card again." },
    { id: "studyMore", title: "Study more", needs: ["grade"],
      subtitle: "Finished today and want more? Study more takes you through all the cards again, in random order." },
    { id: "practiceSection", title: "Practise one section", needs: ["grade"],
      subtitle: "You can also practise a single section, like Organelles." },
    { id: "statistics", title: "Statistics", needs: ["grade"],
      subtitle: "Statistics show how many cards you reviewed today and how long it took." },
  ] },
  { id: "materials", title: "Study materials", icon: Files, steps: [
    { id: "files", title: "Files", needs: ["module"],
      subtitle: "Your PDFs live in Files. Let’s open the biology handout and find the line about the cell membrane." },
    { id: "quotePdf", title: "Quote text from a PDF", needs: ["files", "headings"], desktopOnly: true,
      subtitle: "Select it and choose Quote text. The quote goes into your note and links back to the page." },
    { id: "documents", title: "Documents", needs: ["module"],
      subtitle: "Word documents live here too, like these notes from Microscope Lab." },
    { id: "slides", title: "Slides", needs: ["module"],
      subtitle: "So do PowerPoint slides and Markdown and LaTeX files." },
    { id: "questions", title: "Questions", needs: ["module"],
      subtitle: "From a past paper, drag around the question to crop it. It’s saved under Questions, ready to practise." },
    { id: "lectures", title: "Lecture recording", needs: ["headings"], desktopOnly: true,
      subtitle: "Turn on lecture recordings in Labs, and you can record the lecture right from your note." },
  ] },
  { id: "organize", title: "Organize", icon: ListTodo, steps: [
    { id: "todo", title: "Todo", needs: ["headings"],
      subtitle: "Add a todo, like sketching a cell from memory. It links back to this note." },
    { id: "search", title: "Search and commands", needs: ["headings"],
      subtitle: "Press Command K and type “cell” to find the biology notes. It finds commands too." },
    { id: "shortcuts", title: "Keyboard shortcuts", needs: ["module"], desktopOnly: true,
      subtitle: "Press the question mark key to see every keyboard shortcut." },
  ] },
  { id: "ask", title: "Ask", icon: MessageSquare, steps: [
    { id: "agent", title: "Agent chat", needs: ["headings"], desktopOnly: true,
      subtitle: "Chat is optional, and you can turn it on in Labs. Then ask Claude or Codex about your notes." },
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
