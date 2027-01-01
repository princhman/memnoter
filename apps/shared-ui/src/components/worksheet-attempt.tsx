import { useSelector } from "@tanstack/react-store";
import { WorksheetBeside } from "./worksheet-beside";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { isNativeHost, postNativeEvent } from "@/lib/backend";
import { editorHost } from "@/lib/editor-host";
import { QuestionCropImage, QuestionSheet } from "./question-crop-image";
import { partOutline, questionLabel, type Bank } from "@/lib/question-bank";
import type { WorksheetRevision } from "@/lib/worksheets";
import { answerKey, useWorksheetAnswers } from "@/lib/worksheet-session";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { IconTooltip } from "./ui/icon-tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { WorksheetAnswerEditor } from "./worksheet-answer-editor";
import { WorksheetMark } from "./worksheet-mark";
import { useMarks, useSetMark, worksheetScore } from "@/lib/worksheet-marks";
import { ownPartLabel, questionCropSeams, questionHeadingClass, questionPartCountClass, questionReadingLayout, questionReadingWidth } from "./question-reading-layout";
import { cn } from "@/lib/utils";
import { WORKSHEET_ACTIONS_SLOT, worksheetCrumbSlot, worksheetView } from "@/lib/pdf-pane";

// Validate before walking: missing or cyclic historical content must not crash
// the whole bank, and must never silently fall back to the latest revision.
function pinnedOutline(revision: WorksheetRevision | undefined, label: string) {
  if (!revision?.parts[revision.rootPartId]) return null;
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visited.has(id)) return false;
    visited.add(id);
    return Object.entries(revision.parts).filter(([, part]) => part.parentId === id).every(([child]) => visit(child));
  };
  if (!visit(revision.rootPartId) || visited.size !== Object.keys(revision.parts).length) return null;
  return partOutline(revision, label);
}
// Bank strings are display XML, never editor input. Empty rich paragraphs do
// not count as answers; loaded local drafts carry exact semantic content flags.
function savedHasContent(text: string) {
  if (!text.trim()) return false;
  const xml = new DOMParser().parseFromString(`<answer>${text}</answer>`, "application/xml");
  if (xml.querySelector("parsererror")) return true; // legacy literal plain text
  return !!xml.documentElement.textContent?.trim() || !!xml.querySelector("image, inlineImage, horizontalRule, mention, pdfTextQuote");
}
type AnswerDrafts = Record<string, { text: string; hasContent?: boolean }>;
function isAnswered(bank: Bank, key: string, drafts: AnswerDrafts) {
  return (drafts[key]?.hasContent ?? savedHasContent(drafts[key]?.text ?? bank.answers[key]?.text ?? ""))
    || Object.values(bank.answers[key]?.canvases ?? {}).some(canvas => canvas.revision || canvas.copies.length);
}
export function worksheetProgress(bank: Bank, attemptId: string, drafts: AnswerDrafts = {}) {
  let total = 0; let answered = 0;
  for (const pin of bank.attempts[attemptId]?.questions ?? []) {
    for (const part of pinnedOutline(bank.revisions[pin.revisionId], "") ?? []) if (part.leaf) {
      total++;
      const key = answerKey(attemptId, pin.revisionId, part.id);
      if (isAnswered(bank, key, drafts)) answered++;
    }
  }
  return { total, answered };
}
export function WorksheetAttempt({ moduleId, attemptId, bank, nativeToolbar, onBack }: { moduleId: string; attemptId: string; bank: Bank; nativeToolbar: boolean; onBack: () => void }) {
  const answers = useWorksheetAnswers(moduleId, attemptId);
  // Leaving for a full-screen PDF and coming back keeps the place.
  const [view] = useState(() => worksheetView(moduleId, attemptId));
  const [index, setIndex] = useState(view.index);
  const [folded, setFolded] = useState(view.folded);
  view.index = index;
  view.folded = folded;
  const attempt = bank.attempts[attemptId];
  const marks = useMarks(moduleId);
  const marking = useSetMark(moduleId, attemptId);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [replacement, setReplacement] = useState<{ revisionId: string; partId: string; expected: string } | null>(null);
  const retryAnswer = async (revisionId: string, partId: string, confirmedBase?: string) => {
    const expected = await answers.retryAnswer(revisionId, partId, confirmedBase);
    setReplacement(expected === undefined ? null : { revisionId, partId, expected });
  };
  // Desktop puts the worksheet's title and controls in the window header (the
  // root layout's slots); iPad/iPhone show them in the native toolbar instead.
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!isNativeHost()) setActionsSlot(document.getElementById(WORKSHEET_ACTIONS_SLOT));
  }, []);
  const crumbSlot = useSelector(worksheetCrumbSlot, element => isNativeHost() ? null : element);
  const slots = { crumb: crumbSlot, actions: actionsSlot };
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState("");
  const finished = attempt?.finished === true;
  const requestFinish = () => {
    if (finished || finishing) return;
    setFinishError("");
    setConfirmFinish(true);
  };
  const finish = async () => {
    if (finishing) return;
    setFinishing(true); setFinishError("");
    try {
      // Retained native drawing drafts must be published or discarded first.
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)!;
        const questionInk = key.startsWith("portable-ink:") && key.includes("worksheet-question-annotation:");
        if ((key.startsWith("worksheet-inline-drawing:") || key.startsWith("worksheet-drawing:") || questionInk) && key.includes(attemptId)) throw new Error("Save or discard your unsaved drawing before finishing.");
      }
      await answers.finish();
      // Marking starts at the first question.
      setConfirmFinish(false);
      goToQuestion(0);
    } catch (cause) { setFinishError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setFinishing(false); }
  };
  const close = () => { void answers.flush(); onBack(); };
  const progress = worksheetProgress(bank, attemptId, answers.values);
  const score = finished ? worksheetScore(bank, marks, attemptId).label : "";
  const pending = Object.keys(answers.drafts).length > 0;
  const nativeStatus = answers.error ? "Save failed" : "";
  const questionCount = attempt?.questions.length ?? 0;
  // The bank's own names (A1, B4…), falling back to the position like the bank does.
  const bankOrder = Object.entries(bank.questions).filter(([, question]) => !question.deleted)
    .sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0])).map(([id]) => id);
  const questionLabels = (attempt?.questions ?? []).map((question, number) => {
    const position = bankOrder.indexOf(question.questionId);
    return questionLabel(bank.questions[question.questionId]?.title, position >= 0 ? position + 1 : number + 1);
  });
  const labelsKey = questionLabels.join("\n");
  const currentIndex = Math.min(index, Math.max(0, questionCount - 1));
  const labelCounts = new Map<string, number>();
  for (const name of questionLabels) labelCounts.set(name, (labelCounts.get(name) ?? 0) + 1);
  const describeQuestion = (position: number) => {
    const label = questionLabels[position];
    return labelCounts.get(label) === 1
      ? `Question ${label}` : `Question ${label} (${position + 1}/${questionCount})`;
  };
  const page = useRef<HTMLElement>(null);
  const questionScroll = useRef(view.scroll);
  const pendingScroll = useRef<number | null>(null);
  const goToQuestion = (next: number) => {
    if (!Number.isInteger(next) || next < 0 || next >= questionCount || next === currentIndex) return;
    const scroller = page.current && editorHost.scrollContainer(page.current);
    if (scroller) questionScroll.current.set(currentIndex, pendingScroll.current ?? scroller.scrollTop);
    setIndex(next);
  };
  useLayoutEffect(() => {
    const content = page.current;
    const scroller = content && editorHost.scrollContainer(content);
    if (!content || !scroller) return;
    const top = questionScroll.current.get(currentIndex) ?? 0;
    pendingScroll.current = top;
    const stop = () => {
      pendingScroll.current = null;
      observer.disconnect();
    };
    const restore = () => {
      // Opening the side pane moves the worksheet into its own scroller.
      const scroller = editorHost.scrollContainer(content);
      if (!scroller) return;
      scroller.scrollTop = top;
      if (Math.abs(scroller.scrollTop - top) < 1) stop();
    };
    // A revisited question can be too short until its answers and crops load.
    const observer = new ResizeObserver(restore);
    observer.observe(content);
    observer.observe(scroller);
    const stopOnInput = (event: Event) => {
      if (editorHost.scrollContainer(content)?.contains(event.target as Node)) stop();
    };
    const input = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
    for (const event of input) document.addEventListener(event, stopOnInput, { passive: true });
    restore();
    return () => {
      stop();
      for (const event of input) document.removeEventListener(event, stopOnInput);
    };
  }, [currentIndex]);
  const lastScroll = useRef(() => {});
  lastScroll.current = () => {
    const scroller = page.current && editorHost.scrollContainer(page.current);
    if (scroller) questionScroll.current.set(currentIndex, pendingScroll.current ?? scroller.scrollTop);
  };
  useLayoutEffect(() => () => lastScroll.current(), []);
  const actions = useRef({ close, goToQuestion, finish: requestFinish, retry: () => { void answers.flush(); } });
  actions.current = { close, goToQuestion, finish: requestFinish, retry: () => { void answers.flush(); } };
  useEffect(() => {
    if (!isNativeHost() || !nativeToolbar) return;
    const back = () => actions.current.close();
    const finish = () => actions.current.finish();
    const retry = () => actions.current.retry();
    const question = (event: Event) => {
      const next = Number((event as CustomEvent).detail);
      actions.current.goToQuestion(next);
    };
    window.addEventListener("worksheet-question", question);
    window.addEventListener("worksheet-back", back);
    window.addEventListener("worksheet-finish", finish);
    window.addEventListener("worksheet-retry", retry);
    return () => {
      window.removeEventListener("worksheet-question", question);
      window.removeEventListener("worksheet-back", back);
      window.removeEventListener("worksheet-finish", finish);
      window.removeEventListener("worksheet-retry", retry);
      postNativeEvent("worksheetState", { title: null, answered: 0, total: 0, status: "", index: 0, count: 0 });
    };
  }, [nativeToolbar]);
  useEffect(() => {
    if (isNativeHost() && nativeToolbar) postNativeEvent("worksheetState", { title: attempt?.title || "Worksheet", answered: progress.answered, total: progress.total, status: nativeStatus, finished, score, index: currentIndex, count: questionCount, labels: questionLabels });
  }, [nativeToolbar, attempt?.title, progress.answered, progress.total, nativeStatus, finished, score, currentIndex, questionCount, labelsKey]);
  if (!attempt || attempt.deleted) return <section className="space-y-3"><Button variant="ghost" onClick={close}>Back to questions</Button><p role="alert" className="text-sm text-destructive">This worksheet is unavailable.</p></section>;
  const pin = attempt.questions[currentIndex];
  const revision = pin && bank.revisions[pin.revisionId];
  const label = pin ? questionLabels[currentIndex] : "";
  const outline = pinnedOutline(revision, label);
  const seams = revision && outline ? questionCropSeams(revision, outline, id => folded.has(JSON.stringify([moduleId, answerKey(attemptId, pin!.revisionId, id)]))) : null;
  const answerEditor = (partId: string, partLabel: string) => {
    const key = answerKey(attemptId, pin!.revisionId, partId);
    return <WorksheetAnswerEditor readOnly={finished || finishing} moduleId={moduleId} attemptId={attemptId} revisionId={pin!.revisionId} leafPartId={partId} answer={bank.answers[key]}
      flushDurable={() => answers.flushDurable(pin!.revisionId, partId)} key={`${moduleId}:${key}:text:${answers.resets[key] || 0}`} label={partLabel}
      hasDraft={!!answers.drafts[key]}
      load={() => answers.loadDocument(pin!.revisionId, partId)}
      refresh={(...args) => answers.refreshDocument(pin!.revisionId, partId, ...args)}
      save={(document, expected, text, hasContent) => answers.setDocument(pin!.revisionId, partId, document, expected, text, hasContent)} flush={() => { void answers.flush(); }} />;
  };
  return <WorksheetBeside moduleId={moduleId} attemptId={attemptId} toolbar={slots.actions}><QuestionSheet ref={page} moduleId={moduleId} aria-label={attempt.title || "Worksheet"} className={cn(questionReadingWidth, "question-bank-page space-y-5")}>
    <Dialog open={confirmFinish} onOpenChange={open => { if (!finishing) setConfirmFinish(open); }}>
      <DialogContent><DialogTitle>Finish worksheet?</DialogTitle>
        <p className="text-sm text-muted-foreground">Answers become read-only, ready for you to mark.</p>
        {finishError && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{finishError}</p>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" disabled={finishing} onClick={() => setConfirmFinish(false)}>Cancel</Button><Button disabled={finishing} onClick={() => void finish()}>{finishing ? "Finishing…" : "Finish"}</Button></div>
      </DialogContent>
    </Dialog>
    <Dialog open={replacement !== null} onOpenChange={open => { if (!open) setReplacement(null); }}>
      <DialogContent><DialogTitle>Replace the synced answer?</DialogTitle>
        <p className="text-sm text-muted-foreground">Your local draft will replace the text and drawings saved on the other device.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => setReplacement(null)}>Cancel</Button>
          <Button variant="destructive" disabled={answers.saving} onClick={() => {
            if (replacement) void retryAnswer(replacement.revisionId, replacement.partId, replacement.expected);
          }}>Replace answer</Button>
        </div>
      </DialogContent>
    </Dialog>
    {slots.crumb && createPortal(<div className="flex min-w-0 items-center gap-0.5">
      <IconTooltip label="Back to questions"><Button size="icon-sm" variant="ghost" aria-label="Back to questions" onClick={close}><ChevronLeft /></Button></IconTooltip>
      <h2 title={attempt.title || "Worksheet"} className="min-w-0 truncate text-sm font-medium text-foreground" data-tauri-drag-region="deep">{attempt.title || "Worksheet"}</h2>
    </div>, slots.crumb)}
    {slots.actions && createPortal(<div className="flex items-center gap-1">
      {!finished && <div className="flex w-14 shrink-0 justify-end">
        {answers.error
          ? <IconTooltip label="Save failed. Retry"><Button size="icon-sm" variant="ghost" className="text-destructive" aria-label="Save failed. Retry" onClick={() => void answers.flush()}><AlertTriangle /></Button></IconTooltip>
          : <span role="status" className="text-xs text-muted-foreground">{answers.saving || pending ? "Saving…" : ""}</span>}
      </div>}
      {questionCount > 0 && <nav aria-label="Worksheet questions" className="flex shrink-0 items-center gap-0.5">
        {questionCount > 1 && <IconTooltip label="Previous question"><Button size="icon-xs" variant="ghost" aria-label="Previous question" disabled={currentIndex === 0} onClick={() => goToQuestion(currentIndex - 1)}><ChevronLeft /></Button></IconTooltip>}
        {questionCount <= 3 ? attempt.questions.map((question, number) => <Button key={`${question.revisionId}:${number}`} size="xs" className="min-w-6 max-w-[min(10vw,10rem)] px-1.5 tabular-nums" title={describeQuestion(number)} variant={number === currentIndex ? "default" : "ghost"} aria-label={describeQuestion(number)} aria-current={number === currentIndex ? "step" : undefined} onClick={() => goToQuestion(number)}><span className="truncate">{questionLabels[number]}</span></Button>)
          : <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="xs" variant="ghost" className="gap-1 tabular-nums" title={describeQuestion(currentIndex)} aria-label={`Choose question, ${label}, ${currentIndex + 1} of ${questionCount}`}><span className="max-w-[min(15vw,10rem)] truncate">{label}</span><span>({currentIndex + 1}/{questionCount})</span><ChevronDown className="size-3" /></Button>} />
            <DropdownMenuContent align="end" className="max-h-[min(20rem,var(--available-height))] max-w-[min(24rem,var(--available-width))]">
              <DropdownMenuRadioGroup value={String(currentIndex)} onValueChange={value => goToQuestion(Number(value))}>
                {attempt.questions.map((question, number) => <DropdownMenuRadioItem key={`${question.revisionId}:${number}`} value={String(number)} showIndicator={false} title={describeQuestion(number)} closeOnClick><span className="min-w-0 truncate">{describeQuestion(number)}</span></DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>}
        {questionCount > 1 && <IconTooltip label="Next question"><Button size="icon-xs" variant="ghost" aria-label="Next question" disabled={currentIndex + 1 >= questionCount} onClick={() => goToQuestion(currentIndex + 1)}><ChevronRight /></Button></IconTooltip>}
      </nav>}
      {!finished && <Button size="xs" className="ml-1 rounded-full px-3" disabled={finishing} onClick={requestFinish}>Finish</Button>}
      {score && <span className="ml-1 shrink-0 px-1 text-sm font-medium tabular-nums">{score}</span>}
    </div>, slots.actions)}
    <header className="space-y-2 empty:hidden">
      {answers.error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{answers.error} Your draft is retained.</p>}
      {answers.backupError && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{answers.backupError}</p>}
    </header>
    {!pin ? <p role="alert" className="text-sm text-destructive">This worksheet has no questions.</p> : !outline || !revision || revision.questionId !== pin.questionId ? <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">The pinned question revision is unavailable. Return to questions and try reopening the worksheet.</p> : <article aria-label={`Question ${label}`}>
      {outline.map((part, partIndex) => {
        const key = answerKey(attemptId, pin.revisionId, part.id);
        const foldKey = JSON.stringify([moduleId, key]);
        const collapsed = folded.has(foldKey);
        const root = part.depth === 0;
        const cropIds = revision.parts[part.id].cropIds;
        const layout = questionReadingLayout(part.depth, collapsed, true);
        const descendants = outline.slice(partIndex + 1);
        const end = descendants.findIndex(child => child.depth <= part.depth);
        const inside = descendants.slice(0, end < 0 ? undefined : end);
        const parts = inside.filter(child => child.depth === part.depth + 1).length;
        const answered = collapsed && [part, ...inside].every(item => !item.leaf || isAnswered(bank, answerKey(attemptId, pin.revisionId, item.id), answers.values));
        const toggle = () => {
          void answers.flush();
          setFolded(current => { const next = new Set(current); if (next.has(foldKey)) next.delete(foldKey); else next.add(foldKey); return next; });
        };
        // Keep editors mounted: hiding a subtree must not drop IME input, Yjs
        // bindings, selection or an in-flight drawing/save operation.
        let hidden = false;
        let ancestorDepth = part.depth;
        for (let i = partIndex - 1; i >= 0 && ancestorDepth > 0; i--) {
          const ancestor = outline[i];
          if (ancestor.depth >= ancestorDepth) continue;
          ancestorDepth = ancestor.depth;
          if (folded.has(JSON.stringify([moduleId, answerKey(attemptId, pin.revisionId, ancestor.id)]))) hidden = true;
        }
        return <section key={foldKey} hidden={hidden} className={layout.partClass} style={{ marginLeft: layout.marginLeft }}>
          <h3 className={cn(questionHeadingClass, "worksheet-question-heading")}>
            <span className="bank-disclosure flex h-7 w-4 shrink-0 items-center justify-center"><button type="button" className="text-muted-foreground hover:text-foreground" aria-expanded={!collapsed} aria-label={`${collapsed ? "Expand" : "Fold"} ${part.label}`} onClick={toggle}><ChevronRight size={14} className={collapsed ? "" : "rotate-90"} /></button></span>
            <button type="button" className={cn(layout.labelClass, "worksheet-question-label")} aria-expanded={!collapsed} onClick={toggle}>{root ? label : ownPartLabel(revision.parts[part.id].label)}</button>
            {parts > 0 && collapsed && <button type="button" aria-label={`Show parts of ${part.label}`} aria-expanded={false} className={questionPartCountClass} onClick={toggle}>{parts} {parts === 1 ? "part" : "parts"}</button>}
            {answered && <span className="worksheet-answered relative ml-2 shrink-0 text-xs leading-7 font-normal text-muted-foreground">Answered</span>}
          </h3>
          <div hidden={collapsed} className={layout.contentClass}>
            {cropIds.map((cropId, cropIndex) => {
              const crop = revision.crops[cropId];
              return crop
                ? <QuestionCropImage as="figure" key={`${pin.revisionId}:${cropId}:${crop.assetId}`} assetId={crop.assetId} pixelSize={crop.pixelSize} alt={`Question ${part.label}, crop ${cropIndex + 1}`} seam={seams?.get(cropId)}
                    annotation={isNativeHost() && document.documentElement.classList.contains("native-tablet")
                      ? { moduleId, key: JSON.stringify([moduleId, attemptId, pin.revisionId, cropId, crop.assetId]), editable: !finished && !finishing && !collapsed && !hidden }
                      : undefined} />
                : <p key={cropId} role="alert" className="question-sheet-note">A pinned question crop is unavailable.</p>;
            })}
            {!cropIds.length && !root && <p className="question-sheet-note">No crops yet</p>}
          </div>
          {part.leaf && <div hidden={collapsed} className="question-sheet-answer">
            {answerEditor(part.id, part.label)}
            {finished && <WorksheetMark label={part.label} score={marks.scores[key]} maximum={marks.maximums[part.id]} error={marking.errors[key]}
              onChange={(outOf, given) => void marking.set(pin.revisionId, part.id, outOf, given)} />}
            {answers.errors[key] && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">Couldn't save: {answers.errors[key]} <Button size="sm" variant="ghost" disabled={answers.saving} onClick={() => void retryAnswer(pin.revisionId, part.id)}>Retry</Button><Button size="sm" variant="ghost" disabled={answers.saving} onClick={() => answers.discardAnswer(pin.revisionId, part.id)}>Discard</Button></p>}
          </div>}
        </section>;
      })}
    </article>}
  </QuestionSheet></WorksheetBeside>;
}
