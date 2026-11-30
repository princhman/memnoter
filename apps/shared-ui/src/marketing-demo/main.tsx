import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createRoot } from "react-dom/client";
import { EditorContent, useEditor, type Editor, type JSONContent } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import * as Y from "yjs";
import { CardFace } from "@/components/card-face";
import { ReviewControls } from "@/components/review-controls";
import { TextBubbleMenu } from "@/components/text-bubble-menu";
import { Button } from "@/components/ui/button";
import { cardGroupsOf, clozeIdsOf, extractCards, validatedClozeGroups, isImageNode, type ExtractedCard } from "@/lib/cards";
import { noteExtensions } from "@/lib/editor-schema";
import { CardState, formatInterval, getScheduler, GRADES, previewDue, scheduleReview, type Grade, type Scheduler, type StoredCard } from "@/lib/fsrs";
import "@/App.css";
import "katex/dist/katex.min.css";
import "@/editor-host/theme";
import "./demo.css";

const note = (line = ""): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "The solar system" }] },
    { type: "paragraph", content: [{ type: "text", text: "Mars gets its red colour from iron in its soil." }] },
    { type: "paragraph", content: line ? [{ type: "text", text: line }] : [] },
  ],
});

type DemoCard = ExtractedCard & { imageSrc?: string };

function cardAtCaret({ state: { doc, selection } }: Editor): DemoCard | undefined {
  const { $head } = selection;
  const group = cardGroupsOf(doc).find(({ from, to }) => $head.pos >= from && $head.pos < to);
  const cards = extractCards(doc);
  if (group) return cards.find(({ blockId }) => blockId === group.node.attrs.cardId);

  const selectedNode = selection instanceof NodeSelection ? selection.node : null;
  const images = selectedNode && isImageNode(selectedNode) ? [selectedNode] : [];
  if (!images.length && $head.parent.isTextblock) {
    const blockCards = cards.filter(({ blockId }) => blockId === $head.parent.attrs.cardId);
    // A block with several clozes: review the one the caret is in.
    const cloze = clozeIdsOf($head.parent).find(({ from, to }) => $head.parentOffset >= from && $head.parentOffset <= to);
    // Joined clozes share one card, stored under one member's id.
    const ids = cloze ? validatedClozeGroups($head.parent.attrs.clozeGroups).find(group => group.includes(cloze.id)) ?? [cloze.id] : [];
    const card = blockCards.find(({ id }) => ids.some(clozeId => id === `${$head.parent.attrs.cardId}:${clozeId}`)) ?? blockCards[0];
    if (card) return card;
    $head.parent.forEach(child => { if (isImageNode(child)) images.push(child); });
  }
  for (const { attrs: { imageId, src } } of images) {
    const card = cards.find(({ blockId }) => blockId === imageId);
    if (card) return { ...card, imageSrc: typeof src === "string" && src.startsWith("data:image/") ? src : undefined };
  }
}

function newCard(card: DemoCard, now: number): StoredCard & DemoCard {
  return {
    ...card,
    moduleId: "demo",
    moduleName: "Astronomy",
    dueAt: now,
    stability: 0,
    stabilityFast: 0,
    difficulty: 0,
    scheduledDays: 0,
    learningStep: 0,
    state: CardState.New,
    scheduleStatus: "new",
    lastReviewAt: null,
    reps: 0,
    lapses: 0,
    fsrsModel: null,
  };
}

type Review = { card: ReturnType<typeof newCard>; now: number; preview: Record<Grade, number>; steps: number; result?: string };
function Demo({ scheduler }: { scheduler: Scheduler }) {
  const [doc] = useState(() => new Y.Doc());
  const [card, setCard] = useState<DemoCard>();
  const [review, setReview] = useState<Review | null>(null);
  const [another, setAnother] = useState(false);
  const [ready, setReady] = useState(false);
  const controls = useRef<HTMLDivElement>(null);
  const notePanel = useRef<HTMLDivElement>(null);
  const returning = useRef<"same" | "end" | null>(null);

  const editor = useEditor({
    extensions: noteExtensions({ document: doc, scrollContainer: () => notePanel.current }),
    editorProps: {
      attributes: {
        class: "tiptap",
        role: "textbox",
        "aria-label": "Lecture notes",
        "aria-multiline": "true",
        "aria-describedby": "study-instruction",
        spellcheck: "false",
      },
    },
    onCreate: ({ editor }) => {
      editor.commands.setContent(note("The red planet :: "));
      setReady(true);
    },
    onUpdate: ({ editor }) => setCard(cardAtCaret(editor)),
    onSelectionUpdate: ({ editor }) => setCard(cardAtCaret(editor)),
  });

  const requiredSteps = review?.card.kind === "list" && Array.isArray(review.card.back) ? review.card.back.length : 1;
  const revealed = !!review && review.steps >= requiredSteps;
  const phase = review?.result ? "graded" : review ? "review" : "writing";

  useLayoutEffect(() => {
    if (!ready) return;
    // Keep the fallback in place until the editor and the fonts that lay it out are ready.
    let current = true;
    void document.fonts.ready.then(() => {
      if (current) window.parent.postMessage({ demo: "memnoter", phase }, location.origin);
    });
    return () => { current = false; };
  }, [ready, phase]);

  useLayoutEffect(() => {
    if (phase === "writing") {
      if (returning.current) editor?.commands.focus(returning.current === "end" ? "end" : null, { scrollIntoView: false });
      returning.current = null;
      return;
    }
    controls.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [editor, phase, revealed]);

  function start() {
    if (!card || editor?.view.composing) return;
    const now = Date.now();
    const stored = newCard(card, now);
    setReview({ card: stored, now, preview: previewDue(scheduler, stored, now), steps: 0 });
  }

  function reveal() {
    setReview(current => current && { ...current, steps: Math.min(requiredSteps, current.steps + 1) });
  }

  function rate(rating: Grade) {
    if (!review || !revealed || review.result) return;
    const { card } = scheduleReview(scheduler, review.card, rating, review.now);
    setReview({ ...review, result: `Next review in ${formatInterval(card.dueAt - review.now)}` });
  }

  function edit(blank: boolean) {
    if (blank) {
      editor?.commands.setContent(note());
      setAnother(true);
    }
    returning.current = blank ? "end" : "same";
    setReview(null);
  }

  function reviewKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || review?.result) return;
    const grade = GRADES.find(({ key }) => key === event.key);
    if (grade && revealed) {
      event.preventDefault();
      rate(grade.rating);
    } else if (!revealed && (event.key === " " || event.key === "Enter") && !(event.target instanceof HTMLElement && event.target.closest("button"))) {
      event.preventDefault();
      reveal();
    }
  }

  return (
    <>
      <main className="demo-writing" hidden={!!review}>
        <div className="demo-note" ref={notePanel}>
          <EditorContent editor={editor} />
          <TextBubbleMenu editor={editor} compact />
          <p className="demo-help" id="study-instruction">
            {another ? "Write a question, two colons, then its answer." : "Type Mars after the two colons, or write your own question :: answer."}
          </p>
        </div>
        <section className="demo-preview" aria-label="Flashcard">
          <p className="demo-help font-semibold">Flashcard</p>
          <div className="demo-preview-face">
            {card ? <CardFace {...card} revealed revealedSteps={card.kind === "list" && Array.isArray(card.back) ? card.back.length : 0} /> : <p className="text-muted-foreground">Your question will appear here.</p>}
          </div>
          <div><Button size="lg" disabled={!card} onClick={start}>Review this card</Button></div>
        </section>
      </main>
      {review && (
        <main className="demo-review" onKeyDown={reviewKeys}>
          <div className="demo-review-heading">
            {!review.result && <Button variant="link" onClick={() => edit(false)}>Edit note</Button>}
          </div>
          <section className="demo-review-face" aria-label="Review card" tabIndex={0}>
            <CardFace {...review.card} revealed={revealed} revealedSteps={review.steps} />
          </section>
          <div className="demo-review-actions" ref={controls}>
            {review.result ? (
              <div className="grid gap-3 justify-items-start">
                <p role="status">{review.result}</p>
                <p className="demo-help">In this example</p>
                <Button size="lg" onClick={() => edit(true)}>Try another line</Button>
              </div>
            ) : (
              <>
                <p className="demo-help" style={{ visibility: revealed ? "visible" : "hidden" }}>Example intervals</p>
                <ReviewControls revealed={revealed} preview={review.preview} now={review.now} onReveal={reveal} onRate={rate} />
              </>
            )}
          </div>
        </main>
      )}
    </>
  );
}

void getScheduler().then(scheduler => {
  createRoot(document.getElementById("root")!).render(<Demo scheduler={scheduler} />);
});
