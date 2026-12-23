import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { ArrowUp, ChevronDown, FileText, NotebookText, Square, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { chat, chooseAgent, chooseModel, loadModels, send, stop } from "@/lib/agent/chat";
import { AGENT_NAMES, agentSettings, type AgentId } from "@/lib/agent/settings";
import { documentName } from "@/lib/pdf-state";
import { modulesQuery } from "@/lib/modules";
import { useDocuments } from "@/lib/use-documents";
import { useWhere } from "./host";

function Picker({ label, value, options, onChange, onOpen }: { label: string; value: string; options: { value: string; name: string }[]; onChange: (value: string) => void; onOpen?: () => void }) {
  const name = options.find(option => option.value === value)?.name;
  return <DropdownMenu onOpenChange={open => { if (open) onOpen?.(); }}>
    <DropdownMenuTrigger render={<InputGroupButton aria-label={name ? `${label}: ${name}` : label} className="min-w-0 gap-1 px-2 text-muted-foreground" />}>
      <span className="truncate">{name ?? label}</span>
      <ChevronDown />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" side="top" className="max-h-72 w-auto min-w-44 overflow-y-auto">
      <DropdownMenuRadioGroup value={value} onValueChange={next => onChange(String(next))}>
        {options.length
          ? options.map(option => <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>{option.name}</DropdownMenuRadioItem>)
          : <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading models</p>}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

/** What goes to the agent with the message, each removable. */
function Context() {
  const where = useWhere();
  const excluded = useSelector(chat, state => state.excluded);
  const { data: modules = [] } = useQuery(modulesQuery);
  const { data: documents = [] } = useDocuments();
  const module = modules.find(module => module.id === where.moduleId);
  const file = documents.find(document => document.id === where.documentId);
  const other = documents.find(document => document.id === where.otherDocumentId);
  const chips = [
    module && { key: `module:${module.id}`, name: module.name, Icon: NotebookText },
    file && { key: `file:${file.id}`, name: documentName(file.name), Icon: FileText },
    other && { key: `file:${other.id}`, name: documentName(other.name), Icon: FileText },
  ].filter(chip => !!chip).filter(chip => !excluded.includes(chip.key));
  if (!chips.length) return null;
  return <InputGroupAddon align="block-start" aria-label="Context">
    {chips.map(({ key, name, Icon }) => <span key={key} className="flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-full bg-background pr-1 pl-2 text-xs">
      <Icon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{name}</span>
      <button type="button" aria-label={`Leave out ${name}`} className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => chat.setState(state => ({ ...state, excluded: [...state.excluded, key] }))}><X className="size-3" /></button>
    </span>)}
  </InputGroupAddon>;
}

const AGENTS = (Object.keys(AGENT_NAMES) as AgentId[]).map(value => ({ value, name: AGENT_NAMES[value] }));

export function Composer({ visible }: { visible: boolean }) {
  const status = useSelector(chat, state => state.status);
  const draft = useSelector(chat, state => state.draft);
  const model = useSelector(chat, state => state.model);
  const own = useSelector(chat, state => state.agent);
  const preferred = useSelector(agentSettings, state => state.agent);
  const id = useSelector(chat, state => state.id);
  const agent = own ?? preferred;
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (visible) input.current?.focus({ preventScroll: true }); }, [visible, id]);
  const setDraft = (draft: string) => chat.setState(state => ({ ...state, draft }));
  const submit = () => {
    if (status !== "idle" || !draft.trim()) return;
    const text = draft.trim();
    setDraft("");
    void send(text);
  };
  return <form className="shrink-0 p-3 pt-1" onSubmit={event => { event.preventDefault(); submit(); }}>
    <InputGroup>
      <Context />
      <InputGroupTextarea ref={input} aria-label="Message" rows={2} value={draft} placeholder="Ask about your notes"
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          submit();
        }} />
      <InputGroupAddon>
        <Picker label="Agent" value={agent} options={AGENTS} onChange={value => chooseAgent(value as AgentId)} />
        <Picker label="Model" value={model?.current ?? ""} options={model?.options ?? []} onChange={value => void chooseModel(value)} onOpen={model ? undefined : () => void loadModels()} />
        <div className="ml-auto flex shrink-0">
          {status === "idle"
            ? <IconTooltip label="Send"><InputGroupButton size="icon-sm" variant="default" aria-label="Send" type="submit" disabled={!draft.trim()}><ArrowUp /></InputGroupButton></IconTooltip>
            : <IconTooltip label="Stop"><InputGroupButton size="icon-sm" variant="default" aria-label="Stop" onClick={stop}><Square className="fill-current" /></InputGroupButton></IconTooltip>}
        </div>
      </InputGroupAddon>
    </InputGroup>
  </form>;
}
