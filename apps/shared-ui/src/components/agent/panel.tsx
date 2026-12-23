import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { ArrowUp, ChevronDown, Square, SquarePen, X } from "lucide-react";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToolButton } from "@/components/ui/tool-button";
import { answer, chat, chooseAgent, chooseModel, denyPending, newChat, prepare, send, stop, type Message } from "@/lib/agent/chat";
import { AGENT_NAMES, agentPanel, agentSettings, setAgentPanel, type AgentId } from "@/lib/agent/settings";
import { useAgentHost } from "./host";
import { ReplyMarkdown } from "./markdown";

function Picker({ label, value, options, onChange }: { label: string; value: string; options: { value: string; name: string }[]; onChange: (value: string) => void }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button size="sm" variant="ghost" aria-label={label} className="min-w-0 gap-1" />}>
      <span className="truncate">{options.find(option => option.value === value)?.name ?? value}</span>
      <ChevronDown className="text-muted-foreground" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-auto min-w-40">
      <DropdownMenuRadioGroup value={value} onValueChange={next => onChange(String(next))}>
        {options.map(option => <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>{option.name}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function Entry({ message }: { message: Message }) {
  if (message.type === "user") return <div className="ml-8 self-end whitespace-pre-wrap wrap-break-word rounded-2xl bg-muted px-3 py-2">{message.text}</div>;
  if (message.type === "assistant") return <ReplyMarkdown text={message.text} />;
  if (message.type === "error") return <p role="alert" className="whitespace-pre-wrap wrap-break-word text-destructive">{message.text}</p>;
  if (message.type === "activity") return <p className="text-xs wrap-break-word text-muted-foreground">{message.failed ? `${message.text}: ${message.failed}` : message.text}</p>;
  return <div role="group" aria-label="Approval">
    <p className="wrap-break-word">{message.text}</p>
    {message.state === "pending"
      ? <div className="mt-2 flex gap-2">
        <Button size="sm" onClick={() => answer(message.id, true)}>Allow</Button>
        <Button size="sm" variant="secondary" onClick={() => answer(message.id, false)}>Deny</Button>
      </div>
      : <p className="text-xs text-muted-foreground">{message.state === "allowed" ? "Allowed" : "Denied"}</p>}
  </div>;
}

function Conversation() {
  const { messages, status, progress } = useSelector(chat, state => state);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  });
  const waiting = status !== "idle" && messages[messages.length - 1]?.type !== "assistant"
    && !messages.some(message => message.type === "approval" && message.state === "pending");
  return <div ref={scroller} role="log" aria-label="Conversation" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 text-sm select-text"
    onScroll={event => { const { scrollTop, clientHeight, scrollHeight } = event.currentTarget; atEnd.current = scrollHeight - scrollTop - clientHeight < 40; }}>
    {messages.length
      ? <div className="flex flex-col gap-3">
        {messages.map(message => <Entry key={message.id} message={message} />)}
        {waiting && <p className="animate-pulse text-xs text-muted-foreground motion-reduce:animate-none">{progress ?? "Working"}</p>}
      </div>
      : <p className="flex h-full items-center justify-center text-center text-muted-foreground">{progress ?? "Ask about your notes, cards or files."}</p>}
  </div>;
}

function Composer() {
  const status = useSelector(chat, state => state.status);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = () => {
    if (status !== "idle" || !draft.trim()) return;
    void send(draft.trim());
    setDraft("");
  };
  return <div className="m-3 mt-0 flex shrink-0 items-end gap-2 rounded-2xl bg-muted p-2">
    <textarea ref={input} aria-label="Message" rows={1} value={draft} placeholder="Message"
      className="max-h-40 min-h-7 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-sm outline-none [field-sizing:content] placeholder:text-muted-foreground"
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        submit();
      }} />
    {status === "idle"
      ? <ToolButton label="Send" variant="default" disabled={!draft.trim()} onClick={submit}><ArrowUp /></ToolButton>
      : <ToolButton label="Stop" variant="default" onClick={stop}><Square className="fill-current" /></ToolButton>}
  </div>;
}

const AGENTS = (Object.keys(AGENT_NAMES) as AgentId[]).map(value => ({ value, name: AGENT_NAMES[value] }));

// The page's floating outline sits at the window's edge and must clear the panel.
function clearOutline(pane: HTMLElement | null) {
  if (!pane) return;
  const root = document.documentElement;
  const observer = new ResizeObserver(() => root.style.setProperty("--agent-pane-width", `${pane.getBoundingClientRect().width + 4}px`));
  observer.observe(pane);
  return () => { observer.disconnect(); root.style.removeProperty("--agent-pane-width"); };
}

// Narrower than this, the panel lies over the page instead of squeezing it.
const NARROW = "(max-width: 1000px)";

export default function AgentPanel() {
  useAgentHost();
  const width = useSelector(agentPanel, state => state.width);
  const agent = useSelector(agentSettings, state => state.agent);
  const model = useSelector(chat, state => state.model);
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(prepare, []);
  // Closing the panel denies whatever is waiting.
  useEffect(() => () => denyPending(), []);

  const content = <>
    <div className="flex h-8 shrink-0 items-center gap-1 px-2">
      <Picker label="Agent" value={agent} options={AGENTS} onChange={value => chooseAgent(value as AgentId)} />
      {model && <Picker label="Model" value={model.current} options={model.options} onChange={value => void chooseModel(value)} />}
      <div className="ml-auto flex shrink-0 gap-1">
        <ToolButton label="New chat" onClick={() => { newChat(); prepare(); }}><SquarePen /></ToolButton>
        <ToolButton label="Close agent chat" onClick={() => setAgentPanel({ open: false })}><X /></ToolButton>
      </div>
    </div>
    <Conversation />
    <Composer />
  </>;
  if (narrow) return <aside aria-label="Agent chat" className="absolute inset-y-0 right-0 z-[60] flex w-[min(400px,100%)] flex-col bg-background pt-1 shadow-2xl">{content}</aside>;
  return <ResizablePdfPane paneRef={clearOutline} width={width} onWidthChange={value => setAgentPanel({ width: value })} label="Agent chat" dividerLabel="Resize agent chat">{content}</ResizablePdfPane>;
}
