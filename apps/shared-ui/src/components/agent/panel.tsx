import { useEffect } from "react";
import { useSelector } from "@tanstack/react-store";
import { SquarePen } from "lucide-react";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { PanelTitle, PanelTitleRow } from "@/components/panel-title";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { chat, newChat, restore, send, showChat, showHistory } from "@/lib/agent/chat";
import { SidePanelTabs } from "@/components/side-panel-tabs";
import { setPanelWidth, usePanelWidth } from "@/lib/side-panel";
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

// The chat's name, which opens past chats and leads back from them.
function Title() {
  const view = useSelector(chat, state => state.view);
  const title = useSelector(chat, state => state.title) || "New chat";
  const past = view === "history";
  return <PanelTitleRow>
    <PanelTitle aria-label={`Chat: ${title}. ${past ? "Back to chat" : "Show past chats"}`} aria-expanded={past}
      className="aria-expanded:[&>svg]:rotate-180" onClick={() => past ? showChat() : void showHistory()}>{title}</PanelTitle>
  </PanelTitleRow>;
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

/** Stays mounted behind the page's tabs, so the reply, draft and scroll position stay. */
export default function AgentPanel({ visible }: { visible: boolean }) {
  useAgentHost();
  const width = usePanelWidth();
  const view = useSelector(chat, state => state.view);
  const empty = useSelector(chat, state => !state.messages.length && state.status === "idle");
  const saveError = useSelector(chat, state => state.saveError);
  useEffect(() => { void restore(); }, []);
  useEffect(() => { if (!visible) document.documentElement.style.removeProperty("--agent-pane-width"); }, [visible]);

  return <ResizablePdfPane chat hidden={!visible} paneRef={visible ? clearOutline : undefined} width={width} onWidthChange={setPanelWidth} label="Agent chat" dividerLabel="Resize agent chat">
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <SidePanelTabs tab="chat" controls={<ToolButton label="New chat" onClick={newChat}><SquarePen /></ToolButton>} />
      <Title />
      {view === "history" ? <HistoryList /> : <>
        {empty ? <Empty /> : <Conversation />}
        {saveError && <p role="alert" className="px-4 text-destructive">{saveError}</p>}
        <Composer visible={visible} />
      </>}
    </div>
  </ResizablePdfPane>;
}
