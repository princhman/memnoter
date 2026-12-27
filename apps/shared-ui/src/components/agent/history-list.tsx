import { useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { chat, deleteChat, openChat, renameChat } from "@/lib/agent/chat";
import { dayGroup, type ChatMeta } from "@/lib/agent/history";
import { AGENT_NAMES } from "@/lib/agent/settings";

// Search earns its place once a list no longer fits.
const SEARCH_FROM = 9;

function Row({ item, current, onRename, onDelete }: { item: ChatMeta; current: boolean; onRename: () => void; onDelete: () => void }) {
  return <li className={`group/chat flex items-center rounded-lg pr-1 hover:bg-muted ${current ? "bg-muted" : ""}`}>
    <button type="button" aria-current={current || undefined} className="min-w-0 flex-1 truncate px-2 py-1.5 text-left outline-none focus-visible:underline" onClick={() => void openChat(item.id)}>{item.title}</button>
    <span className="shrink-0 pr-1 text-xs text-muted-foreground group-focus-within/chat:hidden group-hover/chat:hidden">{AGENT_NAMES[item.agent]}</span>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label={`Actions for ${item.title}`} className="sr-only group-focus-within/chat:not-sr-only group-hover/chat:not-sr-only aria-expanded:not-sr-only" />}>
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-36">
        <DropdownMenuItem onClick={onRename}><Pencil />Rename</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}><Trash2 />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </li>;
}

export function HistoryList() {
  const history = useSelector(chat, state => state.history);
  const current = useSelector(chat, state => state.id);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<ChatMeta>();
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<ChatMeta>();
  if (!history) return <div className="min-h-0 flex-1" />;
  if (!history.length) return <p className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">No past chats yet.</p>;
  const found = history.filter(item => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const groups = ["Today", "Yesterday", "Earlier"].map(label => ({ label, items: found.filter(item => dayGroup(item.updatedAt) === label) })).filter(group => group.items.length);
  return <div className="flex min-h-0 flex-1 flex-col">
    {history.length >= SEARCH_FROM && <div className="px-3 pt-1"><Input type="search" aria-label="Search chats" placeholder="Search chats" value={query} onChange={event => setQuery(event.target.value)} className="bg-muted" /></div>}
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
      {groups.map(group => <section key={group.label} aria-label={group.label} className="mb-3">
        <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.label}</h3>
        <ul>{group.items.map(item => <Row key={item.id} item={item} current={item.id === current}
          onRename={() => { setName(item.title); setRenaming(item); }} onDelete={() => setDeleting(item)} />)}</ul>
      </section>)}
    </div>
    <Dialog open={!!renaming} onOpenChange={open => { if (!open) setRenaming(undefined); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Rename chat</DialogTitle></DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={event => {
          event.preventDefault();
          if (renaming) void renameChat(renaming.id, name);
          setRenaming(undefined);
        }}>
          <Input autoFocus aria-label="Chat name" value={name} onChange={event => setName(event.target.value)} />
          <DialogFooter><Button type="submit" disabled={!name.trim()}>Rename</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={!!deleting} onOpenChange={open => { if (!open) setDeleting(undefined); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Delete this chat?</DialogTitle></DialogHeader>
        <p className="text-muted-foreground wrap-break-word">{deleting?.title}</p>
        <DialogFooter>
          <Button variant="destructive" onClick={() => {
            if (deleting) void deleteChat(deleting.id).then(kept => { if (kept) toast(kept); }, error => toast.error(`Could not delete the chat. ${error}`));
            setDeleting(undefined);
          }}>Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
