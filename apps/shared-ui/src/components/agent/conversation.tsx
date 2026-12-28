import { useState, type ReactNode } from "react";
import { useSelector } from "@tanstack/react-store";
import { ArrowUpRight, CircleAlert, FileSearch, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ui/message";
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport } from "@/components/ui/message-scroller";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { answer, chat, retry, setUpAgent, shownAgent, signInAgain, type Message as Entry } from "@/lib/agent/chat";
import { setup } from "@/lib/agent/setup";
import { signIn } from "@/lib/agent/sign-in";
import { MentionLink } from "@/components/mentions";
import { openTarget } from "./host";
import { ChangeDiff } from "./change-diff";
import { ReplyMarkdown } from "./markdown";
import { SignInControls } from "./sign-in";
import { SetupControls, useProbe } from "./setup";

type StepEntry = Extract<Entry, { type: "step" }>;
type ApprovalEntry = Extract<Entry, { type: "approval" }>;

// "Read Lecture 4.pdf" while it happens.
const DOING: Record<string, string> = {
  Read: "Reading", Checked: "Checking", Searched: "Searching", Listed: "Listing", Opened: "Opening", Added: "Adding",
  Edited: "Editing", Deleted: "Deleting", Created: "Creating", Renamed: "Renaming", Updated: "Updating", Marked: "Marking", Moved: "Moving",
};
export const doing = (label: string) => label.replace(/^\w+/, word => DOING[word] ?? word);

/** What the agent is doing this instant. */
function Live({ label }: { label: string }) {
  return <Trace><TraceLine status="running" role="status"><TraceTitle>{label}</TraceTitle></TraceLine></Trace>;
}

/** The turn's reading and searching, folded into one line once done. */
function Looked({ steps, live }: { steps: StepEntry[]; live: boolean }) {
  const running = steps.find(step => step.state === "running");
  if (live && running) return <Live label={doing(running.label)} />;
  if (steps.length === 1) return <Trace><TraceLine><TraceIcon><FileSearch /></TraceIcon><TraceTitle>{steps[0].label}</TraceTitle></TraceLine></Trace>;
  return <Trace>
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine><TraceIcon><FileSearch /></TraceIcon><TraceTitle>{`Looked at ${steps.length} things`}</TraceTitle></TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-1">
        {steps.map(step => <TraceLine key={step.id}><TraceTitle>{step.label}</TraceTitle></TraceLine>)}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>;
}

/** A change to the user's data, or a failure: always in sight. */
function Change({ step }: { step: StepEntry }) {
  if (step.state === "failed") return <Trace>
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine status="error"><TraceIcon><CircleAlert /></TraceIcon><TraceTitle>{`Failed: ${step.label}`}</TraceTitle></TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>{step.failed}</TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>;
  if (step.state === "running") return <Live label={doing(step.label)} />;
  const Icon = step.label.startsWith("Deleted") ? Trash2 : step.label.startsWith("Added") || step.label.startsWith("Created") ? Plus : Pencil;
  const line = <TraceLine className="text-foreground"><TraceIcon><Icon /></TraceIcon><TraceTitle>{step.label}</TraceTitle></TraceLine>;
  const target = step.target;
  return <Trace>
    {target
      ? <button type="button" className="group/change flex items-center gap-1 hover:underline" onClick={() => void openTarget(target)}>
        {line}<ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground group-hover/change:text-foreground" />
      </button>
      : line}
    {step.diff && <ChangeDiff {...step.diff} />}
  </Trace>;
}

function Quote({ label, text }: { label?: string; text: string }) {
  return <figure className="flex flex-col gap-1">
    {label && <figcaption className="text-xs text-muted-foreground">{label}</figcaption>}
    <blockquote className="max-h-40 overflow-y-auto wrap-break-word rounded-lg bg-background px-3 py-2 select-text"><ReplyMarkdown text={text} /></blockquote>
  </figure>;
}

function Confirmation({ entry }: { entry: ApprovalEntry }) {
  const [open, setOpen] = useState(false);
  if (entry.state !== "pending") return <Trace>
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine><TraceTitle>{`${entry.state === "allowed" ? "Allowed" : "Denied"}: ${entry.text}`}</TraceTitle></TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">
        {entry.removes && <Quote text={entry.removes} />}
        {entry.adds && <Quote text={entry.adds} />}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>;
  return <div role="group" aria-label="Approval" className="flex flex-col gap-3 rounded-2xl bg-muted p-3">
    <p className="font-medium wrap-break-word">{entry.text}</p>
    {entry.removes && <Quote label={entry.adds ? "Removes" : undefined} text={entry.removes} />}
    {entry.adds && <Quote label={entry.removes ? "Puts in" : undefined} text={entry.adds} />}
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="ghost" onClick={() => answer(entry.id, false)}>Deny</Button>
      <Button size="sm" variant={entry.destructive ? "destructive" : "default"} onClick={() => answer(entry.id, true)}>Allow</Button>
    </div>
  </div>;
}

/** `ready` is what to offer once nothing is missing any more, as in a saved chat. */
function SetUp({ ready }: { ready: ReactNode }) {
  const agent = shownAgent(), probe = useProbe(agent);
  if (probe?.state === "ready") return ready;
  return <SetupControls agent={agent} probe={probe} onSetUp={() => void setUpAgent(agent)} />;
}

function Failed({ entry, again }: { entry: Extract<Entry, { type: "error" }>; again: boolean }) {
  const agent = shownAgent();
  const waiting = useSelector(signIn, state => state.waiting);
  const installing = useSelector(setup, state => state.running);
  const tryAgain = entry.retry && <Button size="sm" variant="outline" onClick={() => void retry()}><RotateCcw />Try again</Button>;
  // Not set up and signed out are states to act on, not failures, and the line
  // under them says enough while that is under way.
  const state = entry.setup || entry.signedOut;
  const underway = again && state && (installing === agent || waiting === agent);
  return <div className="flex flex-col items-start gap-2">
    {!underway && (state ? <p className="select-text">{entry.text}</p>
      : <p role="alert" className="flex gap-2 whitespace-pre-wrap wrap-break-word text-destructive">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 select-text">{entry.text}</span>
      </p>)}
    {again && (entry.setup ? <SetUp ready={tryAgain} />
      : entry.signedOut ? <SignInControls agent={agent} onSignIn={method => void signInAgain(method)}>{!waiting && tryAgain}</SignInControls>
      : tryAgain)}
  </div>;
}

/** `retryFrom` is the id of the chat's last message while nothing is running. */
function Reply({ entries, live, waiting, retryFrom }: { entries: Entry[]; live: boolean; waiting: string; retryFrom?: number }) {
  const reads = entries.filter((entry): entry is StepEntry => entry.type === "step" && entry.kind === "read" && !entry.citation && entry.state !== "failed");
  const changes = entries.filter((entry): entry is StepEntry => entry.type === "step" && entry.kind !== "read" && entry.state === "done");
  const last = entries[entries.length - 1];
  // Something in the list already moves while it works.
  const busy = last && (last.type === "assistant" || (last.type === "step" && last.state === "running") || (last.type === "approval" && last.state === "pending"));
  return <Message>
    <MessageContent className="gap-3">
      {entries.map(entry => {
        switch (entry.type) {
          case "assistant": return <ReplyMarkdown key={entry.id} text={entry.text} />;
          case "step":
            if (entry.citation && entry.target) return <button key={entry.id} type="button"
              className="flex w-full flex-col gap-1 rounded-lg bg-muted px-3 py-2 text-left text-sm hover:bg-accent"
              onClick={() => void openTarget(entry.target!)}>
              <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground"><FileSearch className="size-3.5" />{entry.label}<ArrowUpRight className="size-3.5" /></span>
              <span className="wrap-anywhere">“{entry.citation}”</span>
            </button>;
            if (entry.kind === "read" && !entry.citation && entry.state !== "failed") return entry === reads[0] ? <Looked key={entry.id} steps={reads} live={live} /> : null;
            if (changes.length >= 3 && entry.state === "done") {
              if (entry !== changes[0]) return null;
              return <Trace key={entry.id}>
                <TraceCollapsible>
                  <TraceCollapsibleTrigger>
                    <TraceLine><TraceIcon><Pencil /></TraceIcon><TraceTitle>{changes.length} changes</TraceTitle></TraceLine>
                  </TraceCollapsibleTrigger>
                  <TraceCollapsibleContent className="flex flex-col gap-3">
                    {changes.map(step => <Change key={step.id} step={step} />)}
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              </Trace>;
            }
            return <Change key={entry.id} step={entry} />;
          case "approval": return <Confirmation key={entry.id} entry={entry} />;
          case "error": return <Failed key={entry.id} entry={entry} again={entry.id === retryFrom} />;
          case "notice": return <p key={entry.id} className="text-muted-foreground">{entry.text}</p>;
          default: return null;
        }
      })}
      {live && !busy && <Live label={waiting} />}
    </MessageContent>
  </Message>;
}

// A turn is what the user said, then everything that answered it.
function turns(messages: Entry[]) {
  const out: { id: number; asked?: Extract<Entry, { type: "user" }>; reply: Entry[] }[] = [];
  for (const entry of messages) {
    if (entry.type === "user") out.push({ id: entry.id, asked: entry, reply: [] });
    else if (out.length) out[out.length - 1].reply.push(entry);
    else out.push({ id: entry.id, reply: [entry] });
  }
  return out;
}

export function Conversation() {
  const messages = useSelector(chat, state => state.messages);
  const status = useSelector(chat, state => state.status);
  const progress = useSelector(chat, state => state.progress);
  const id = useSelector(chat, state => state.id);
  const all = turns(messages);
  const asking = messages.find(message => message.type === "approval" && message.state === "pending") as ApprovalEntry | undefined;
  return <MessageScrollerProvider key={id} autoScroll defaultScrollPosition="end">
    {/* Stays mounted, so a new request is read out. */}
    <p role="status" className="sr-only">{asking ? `Approval needed: ${asking.text}` : ""}</p>
    <MessageScroller className="min-h-0 flex-1">
      <MessageScrollerViewport aria-label="Conversation" className="scroll-fade-b">
        <MessageScrollerContent className="gap-5 px-4 py-3" aria-busy={status !== "idle"}>
          {all.flatMap((turn, index) => {
            const live = index === all.length - 1 && status !== "idle";
            return [
              turn.asked && <MessageScrollerItem key={turn.asked.id} messageId={String(turn.asked.id)} scrollAnchor>
                <Message align="end"><MessageContent>
                  <Bubble align="end" variant="muted"><BubbleContent className="whitespace-pre-wrap select-text">{turn.asked.parts
                    ? turn.asked.parts.map((part, index) => typeof part === "string" ? part
                      : <span key={index} className="mention-chip"><MentionLink inline target={part.target} fallback={part.label} /></span>)
                    : turn.asked.text}</BubbleContent></Bubble>
                </MessageContent></Message>
              </MessageScrollerItem>,
              (turn.reply.length > 0 || live) && <MessageScrollerItem key={`reply-${turn.id}`} messageId={`reply-${turn.id}`}>
                <Reply entries={turn.reply} live={live} waiting={progress ?? "Thinking"} retryFrom={status === "idle" ? messages[messages.length - 1]?.id : undefined} />
              </MessageScrollerItem>,
            ];
          })}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  </MessageScrollerProvider>;
}
