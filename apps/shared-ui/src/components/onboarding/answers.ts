const answers: [RegExp, string][] = [
  [/sync|devices?|phone|ipad|cloud/i, "Sync is optional. Turn it on in Settings to keep notes and review progress in step across devices. Sync is end-to-end encrypted."],
  [/import|obsidian|deck|apkg/i, "On desktop, you can import Anki decks (.apkg) and Markdown notes from Obsidian."],
  [/free|price|cost|pay|open source/i, "Memnoter is free and open source under the MIT license. You can use it without an account."],
  [/pdf|paper|lecture|slide|worksheet/i, "Add a PDF to a module to highlight it and quote it in your notes. You can crop questions from past papers into a question bank and answer them in a worksheet."],
  [/schedul|fsrs|algorithm|when|often|forget/i, "Memnoter uses FSRS, the same scheduler Anki uses. How you grade a card helps determine when you’ll see it again."],
  [/backup|lose|data|private|privacy|local|offline/i, "Notes live on your device and work offline. Memnoter keeps automatic backups. Sync is optional."],
  [/image|diagram|occlusion|picture/i, "Paste a diagram and mask its labels. Each mask can become a card."],
  [/math|latex|equation|formula/i, "Memnoter renders LaTeX as you type. You can put equations in flashcards too."],
  [/card|cloze|flashcard|::|hide/i, "Write question :: answer on a line for a basic card, or select words and choose Cloze to hide them during review."],
  [/anki/i, "Memnoter can import Anki decks (.apkg) on desktop and uses the same FSRS scheduler."],
];

export function answerFor(question: string) {
  return answers.find(([pattern]) => pattern.test(question))?.[1] ??
    "Try asking about sync, importing notes, PDFs, flashcards, or how reviews are scheduled.";
}
