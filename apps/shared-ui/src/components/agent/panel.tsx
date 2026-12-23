import { useEffect, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { ArrowLeft, ChevronDown, SquarePen, X } from "lucide-react";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { chat, newChat, restore, send, showChat, showHistory } from "@/lib/agent/chat";
import { agentPanel, closeChat, setAgentPanel } from "@/lib/agent/settings";
import { cn } from "@/lib/utils";
import { Composer } from "./composer";
import { Conversation } from "./conversation";
import { HistoryList } from "./history-list";
import { useAgentHost, useWhere } from "./host";

const SUGGESTIONS = {
  note: ["Summarise this note", "Make flashcards from this section", "What should I review today?"],
  file: ["Summarise this file", "What are the key definitions?", "Make flashcards from this file"],
  questions: ["What questions are in this module?", "Which questions did I lose marks on?", "Make a worksheet from these questions"],
  review: ["Which cards do I keep getting wrong?", "What is due today?", "How is my retention?"],
  other: ["What should I review today?", "Which cards do I keep getting wrong?", "What did I add to my todos?"],
};

function Empty() {
  const { page } = useWhere();
  const status = useSelector(chat, state => state.status);
  return <div className="flex min-h-0 flex-1 flex-col items-start justify-end gap-1 overflow-y-auto px-3 pb-2">
    {SUGGESTIONS[page].map(suggestion => <Button key={suggestion} variant="secondary" size="sm" disabled={status !== "idle"}
      className="h-auto min-h-7 max-w-full rounded-full py-1 text-left font-normal whitespace-normal" onClick={() => void send(suggestion)}>{suggestion}</Button>)}
  </div>;
}

/** The header button that opened the panel closes it; only an overlay, which covers it, needs its own. */
function Header({ closable }: { closable: boolean }) {
  const title = useSelector(chat, state => state.title);
  const view = useSelector(chat, state => state.view);
  return <div className="flex h-8 shrink-0 items-center gap-1 px-2">
    {view === "history"
      ? <Button variant="ghost" size="sm" className="min-w-0 gap-1.5" onClick={showChat}><ArrowLeft /><span className="truncate">Chats</span></Button>
      : <Button variant="ghost" size="sm" className="min-w-0 shrink gap-1" aria-label={`${title || "New chat"}, show past chats`} onClick={() => void showHistory()}>
        <span className="truncate">{title || "New chat"}</span><ChevronDown className="text-muted-foreground" />
      </Button>}
    <div className="ml-auto flex shrink-0 gap-1">
      <ToolButton label="New chat" onClick={newChat}><SquarePen /></ToolButton>
      {closable && <ToolButton label="Close agent chat" onClick={closeChat}><X /></ToolButton>}
    </div>
  </div>;
}

// The page's floating outline sits at the window's edge and must clear the panel.
function clearOutline(pane: HTMLElement | null) {
  if (!pane) return;
  const root = document.documentElement;
  const observer = new ResizeObserver(() => {
    if (getComputedStyle(pane).visibility === "hidden") root.style.removeProperty("--agent-pane-width");
    else root.style.setProperty("--agent-pane-width", `${pane.getBoundingClientRect().width + 4}px`);
  });
  observer.observe(pane);
  return () => { observer.disconnect(); root.style.removeProperty("--agent-pane-width"); };
}

// Narrower than this, the panel lies over the page instead of squeezing it.
const NARROW = "(max-width: 1000px)";

/** Stays mounted behind Files, so the reply, draft and scroll position stay. */
export default function AgentPanel({ visible }: { visible: boolean }) {
  useAgentHost();
  const width = useSelector(agentPanel, state => state.width);
  const view = useSelector(chat, state => state.view);
  const empty = useSelector(chat, state => !state.messages.length && state.status === "idle");
  const saveError = useSelector(chat, state => state.saveError);
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => { void restore(); }, []);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => { if (!visible) document.documentElement.style.removeProperty("--agent-pane-width"); }, [visible]);

  const content = <div className="flex min-h-0 flex-1 flex-col text-sm">
    <Header closable={narrow} />
    {view === "history" ? <HistoryList /> : <>
      {empty ? <Empty /> : <Conversation />}
      {saveError && <p role="alert" className="px-4 text-destructive">{saveError}</p>}
      <Composer visible={visible} />
    </>}
  </div>;
  if (narrow) return <aside aria-label="Agent chat" className={cn("absolute inset-y-0 right-0 z-[60] flex w-[min(400px,100%)] flex-col bg-background pt-1 shadow-2xl", !visible && "pointer-events-none invisible")}>{content}</aside>;
  return <ResizablePdfPane chat hidden={!visible} paneRef={visible ? clearOutline : undefined} width={width} onWidthChange={value => setAgentPanel({ width: value })} label="Agent chat" dividerLabel="Resize agent chat">{content}</ResizablePdfPane>;
}
