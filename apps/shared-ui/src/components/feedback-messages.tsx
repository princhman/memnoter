// "Conversations": the list of messages available to this account or install and the
// conversation behind each. It reads like mail, not chat: no bubbles, typing
// marks or presence. Also what it shares with Contact us.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useSelector } from "@tanstack/react-store";
import { ArrowLeft, Download, Paperclip, Play, X } from "lucide-react";
import { IconTooltip } from "@/components/icon-tooltip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { call } from "@/lib/backend";
import {
  attachReplyFiles, removeReplyFile, editReply, feedbackMessages, fetchFile, loadConversation, loadMessages, sendReply, verifyFeedbackEmail,
  type Attachment, type Entry, type Status,
} from "@/lib/feedback-messages";
import { formatKeys, isComposingKey } from "@/lib/shortcuts";
import { syncStatusStore } from "@/lib/sync/manager";

// Focus is a thin solid line, calmer than the thick ring other fields take.
export const focusClass = "outline-none focus-visible:outline-1 focus-visible:outline-solid focus-visible:outline-ring focus-visible:ring-0";
// All fields look alike.
export const fieldClass = `rounded-lg border-0 bg-muted text-sm placeholder:text-muted-foreground ${focusClass}`;

/** A file dropped while a window is open must not reach the note behind it, or make the webview open the file. */
export function useHeldDrops(open: boolean, take?: (files: File[]) => unknown) {
  useEffect(() => {
    if (!open) return;
    const receive = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "drop") take?.(Array.from(event.dataTransfer.files));
    };
    window.addEventListener("dragover", receive, true);
    window.addEventListener("drop", receive, true);
    return () => {
      window.removeEventListener("dragover", receive, true);
      window.removeEventListener("drop", receive, true);
    };
  }, [open, take]);
}

const statusLabels: Record<Status, string> = { received: "Received", answered: "Answered", done: "Done" };

function date(value: string, time?: boolean) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleString(undefined, {
    month: "short", day: "numeric",
    year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    ...(time ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

/** What stands in the middle while there is nothing to show. */
function Nothing({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
    <p role={retry ? "alert" : "status"}>{children}</p>
    {retry && <Button type="button" variant="ghost" onClick={retry}>Try again</Button>}
  </div>;
}

function FeedbackEmailVerification({ codeSent, onCodeSent }: { codeSent: boolean; onCodeSent: () => void }) {
  const email = useSelector(syncStatusStore, state => state.account?.email);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function verify(value?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await verifyFeedbackEmail(value);
      if (value === undefined) {
        onCodeSent();
        setCode("");
        input.current?.focus();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify your email. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="flex w-full max-w-sm flex-col gap-2" onSubmit={event => {
    event.preventDefault();
    void verify(codeSent ? code : undefined);
  }}>
    {codeSent ? <>
      <Label htmlFor="feedback-email-code" className="block wrap-anywhere text-sm leading-snug">Code sent to {email}</Label>
      <div className="flex items-center gap-2">
        <Input id="feedback-email-code" ref={input} aria-label="Verification code" autoFocus autoComplete="one-time-code"
          inputMode="numeric" pattern="\d{6}" maxLength={6} required readOnly={busy}
          value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ""))} />
        <Button type="submit" disabled={busy || code.length !== 6}>{busy ? "Working…" : "Verify email"}</Button>
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-start" disabled={busy} onClick={() => void verify()}>Send new code</Button>
    </> : <>
      <p className="text-sm text-muted-foreground">Verify your email to see conversations from the feedback website.</p>
      <Button type="submit" className="self-start" disabled={busy}>{busy ? "Sending code…" : "Email me a code"}</Button>
    </>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </form>;
}

function FeedbackMessageList({ onOpen, codeSent, onCodeSent }: { onOpen: (id: string) => void; codeSent: boolean; onCodeSent: () => void }) {
  const { data, loading, error } = useSelector(feedbackMessages, state => state.list);
  const canLoad = useSelector(feedbackMessages, state => state.sent || !!state.account);
  const needsEmailVerification = useSelector(feedbackMessages, state => state.needsEmailVerification);
  useEffect(() => { if (canLoad) void loadMessages(); }, [canLoad]);
  if (!canLoad) return <Nothing>No conversations yet.</Nothing>;
  if (!data) {
    return error && !loading ? <Nothing retry={() => void loadMessages()}>{error}</Nothing> : <Nothing>Loading…</Nothing>;
  }
  const verification = needsEmailVerification && <FeedbackEmailVerification codeSent={codeSent} onCodeSent={onCodeSent} />;
  if (!data.length) return verification
    ? <div className="flex flex-1 items-center justify-center">{verification}</div>
    : <Nothing>No conversations yet.</Nothing>;
  return <>
    <ul className="-mx-2.5 min-h-0 flex-1 overflow-y-auto">
      {data.map(message => <li key={message.id}>
        <button type="button" onClick={() => onOpen(message.id)}
          className={`group flex w-full items-baseline gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-accent hover:text-accent-foreground ${focusClass}`}>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate">{message.title}</span>
            {message.unread && <span className="size-1.5 shrink-0 rounded-full bg-primary"><span className="sr-only">New answer</span></span>}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground group-hover:text-accent-foreground">{statusLabels[message.status]}</span>
          <span className="w-12 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums group-hover:text-accent-foreground">
            {date(message.updatedAt)}
          </span>
        </button>
      </li>)}
    </ul>
    {verification}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </>;
}

const inlineImages = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Saves a file where the user chooses, saying so while it works and if it fails. */
function useDownload(file: Attachment) {
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  async function download() {
    if (state.busy) return;
    setState({ busy: true });
    try {
      const bytes = new Uint8Array(await (await fetchFile(file)).arrayBuffer());
      await call("save_download", { name: file.name, bytes: Array.from(bytes) });
      setState({});
    } catch (error) {
      setState({ error: error instanceof Error ? error.message : "Could not save it." });
    }
  }
  const note = <span role="status" className={`shrink-0 text-xs ${state.error ? "text-destructive" : "text-muted-foreground"}`}>
    {state.busy ? "Downloading…" : state.error}
  </span>;
  return { busy: state.busy, download: () => void download(), note };
}

function FileDownload({ file }: { file: Attachment }) {
  const { busy, download, note } = useDownload(file);
  return <div className="flex min-w-0 items-center gap-2">
    <IconTooltip label="Download">
      <Button type="button" variant="ghost" aria-disabled={busy || undefined} className="-ml-2.5 max-w-full min-w-0" onClick={download}>
        <Paperclip aria-hidden="true" />
        <span className="truncate">{file.name}</span>
      </Button>
    </IconTooltip>
    {note}
  </div>;
}

function MediaPreview({ file }: { file: Attachment }) {
  const video = file.type.startsWith("video/");
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const { download, note } = useDownload(file);
  const { name, type, url: path } = file;
  useEffect(() => {
    if (video && !open) return;
    let made: string | undefined;
    let gone = false;
    setFailed(false);
    fetchFile({ name, type, url: path }).then(blob => {
      if (gone) return;
      made = URL.createObjectURL(new Blob([blob], { type }));
      setUrl(made);
    }, () => { if (!gone) setFailed(true); });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [name, type, path, video, open]);
  if (failed) return <FileDownload file={file} />;
  return <div className="flex min-w-0 shrink-0 items-center gap-2">
    <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" aria-label={`${video ? "Play" : "Preview"} ${name}`} onClick={() => setOpen(true)}
        className={`flex min-w-0 items-center gap-2 rounded-md bg-muted p-1 hover:bg-accent ${video ? "px-3 py-2" : "h-20"} ${focusClass}`}>
        {video ? <><Play className="size-4 shrink-0" /><span className="truncate">{name}</span></>
          : url && <img src={url} alt={name} onError={() => setFailed(true)} className="h-full w-auto rounded object-contain" />}
      </button>
      <DialogContent data-holds-shortcuts className="sm:max-w-[min(90vw,64rem)]">
        <DialogHeader><DialogTitle className="truncate">{name}</DialogTitle></DialogHeader>
        {!url ? <p role="status">Loading…</p> : video
          ? <video controls autoPlay playsInline src={url} onError={() => setFailed(true)} className="max-h-[75dvh] w-full" />
          : <img src={url} alt={name} className="max-h-[75dvh] w-full object-contain" />}
      </DialogContent>
    </Dialog>
    <IconTooltip label="Download">
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Download ${name}`} onClick={download}><Download /></Button>
    </IconTooltip>
    {note}
  </div>;
}

function Message({ entry }: { entry: Entry }) {
  return <article className="flex flex-col gap-1">
    <p className="flex items-baseline gap-2 text-xs">
      <span className="font-medium">{entry.from === "you" ? "You" : entry.author || "Memnoter"}</span>
      <time dateTime={entry.at} className="text-muted-foreground">{date(entry.at, true)}</time>
    </p>
    {/* Plain text, whatever it looks like. */}
    <p className="break-words whitespace-pre-wrap select-text">{entry.text}</p>
    {entry.files?.map(file => inlineImages.includes(file.type) || ["video/mp4", "video/webm", "video/quicktime"].includes(file.type)
      ? <MediaPreview key={file.url} file={file} /> : <FileDownload key={file.url} file={file} />)}
  </article>;
}

function FeedbackConversation({ id }: { id: string }) {
  const conversation = useSelector(feedbackMessages, state => state.conversations[id]);
  const reply = useSelector(feedbackMessages, state => state.replies[id]);
  const unread = useSelector(feedbackMessages, state => !!state.list.data?.find(message => message.id === id)?.unread);
  const picker = useRef<HTMLInputElement>(null);
  const shown = useRef<string>(undefined);
  useEffect(() => {
    // Again when an answer arrives while it is open.
    if (shown.current === id && !unread) return;
    shown.current = id;
    void loadConversation(id);
  }, [id, unread]);

  // It opens at the start of the newest message.
  const scroller = useRef<HTMLDivElement>(null);
  const count = conversation?.data?.entries.length;
  useLayoutEffect(() => {
    const last = scroller.current?.lastElementChild as HTMLElement | null | undefined;
    if (scroller.current && last) scroller.current.scrollTop = last.offsetTop;
  }, [count]);

  if (!conversation?.data) {
    return conversation?.error
      ? <Nothing retry={() => void loadConversation(id)}>{conversation.error}</Nothing> : <Nothing>Loading…</Nothing>;
  }
  const problem = reply?.error ?? conversation.error;
  return <>
    <div ref={scroller} className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      {conversation.data.entries.map(entry => <Message key={entry.id} entry={entry} />)}
    </div>
    <form className="flex flex-col gap-2" onPaste={event => {
      if (!event.clipboardData.files.length) return;
      event.preventDefault();
      attachReplyFiles(id, Array.from(event.clipboardData.files));
    }} onSubmit={event => {
      event.preventDefault();
      void sendReply(id);
    }}>
      <textarea aria-label="Reply" placeholder="Reply" value={reply?.text ?? ""} readOnly={reply?.sending}
        className={`h-14 w-full shrink-0 resize-none p-2.5 ${fieldClass}`}
        onChange={event => editReply(id, event.target.value)} />
      {!!reply?.files?.length && <div className="flex gap-1 overflow-x-auto">
        {reply.files.map(({ id: fileId, file }) =>
          <Button key={fileId} type="button" variant="secondary" size="sm" className="max-w-44"
            aria-label={`Remove ${file.name}`} disabled={reply.sending} onClick={() => removeReplyFile(id, fileId)}>
            <span className="truncate">{file.name}</span><X />
          </Button>)}
      </div>}
      <div className="flex items-center justify-end gap-2">
        <input hidden multiple type="file" ref={picker} accept=".png,.jpg,.jpeg,.gif,.webp,.heic,.mp4,.mov,.webm,.pdf,.txt,.log,.csv,.md"
          onChange={event => {
            attachReplyFiles(id, Array.from(event.target.files ?? []));
            event.target.value = "";
          }} />
        <IconTooltip label="Attach files">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Attach files" disabled={reply?.sending}
            onClick={() => picker.current?.click()}><Paperclip /></Button>
        </IconTooltip>
        <p role="alert" className="mr-auto line-clamp-2 min-w-0 text-xs text-destructive">{problem}</p>
        <IconTooltip label="Send reply" hint={formatKeys("Mod-Enter")}>
          {/* aria-disabled keeps focus on the button while it sends. */}
          <Button type="submit" className="min-w-24 aria-disabled:opacity-70" disabled={!reply?.text.trim() && !reply?.files?.length}
            aria-disabled={reply?.sending || undefined}>
            {reply?.sending ? "Sending…" : "Send"}
          </Button>
        </IconTooltip>
      </div>
    </form>
  </>;
}

export function MessagesDialog({ open, onClose, helpTrigger }: {
  open: boolean;
  onClose: () => void;
  helpTrigger: RefObject<HTMLButtonElement | null>;
}) {
  // The open conversation, or the list without one.
  const [id, setId] = useState<string>();
  const [codeSent, setCodeSent] = useState(false);
  // It opens on the list, and keeps what it shows while it closes.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setId(undefined);
  }
  const status = useSelector(feedbackMessages, state => {
    const status = id ? state.conversations[id]?.data?.status : undefined;
    return status && statusLabels[status];
  });
  const body = useRef<HTMLDivElement>(null);
  // Focus follows the view, as the control that changed it is gone.
  const focused = useRef(id);
  useEffect(() => {
    if (focused.current !== id) body.current?.focus();
    focused.current = id;
  }, [id]);
  useHeldDrops(open, files => { if (id) attachReplyFiles(id, files); });

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      {/* One height, so loading and opening a conversation move nothing. */}
      <DialogContent data-holds-shortcuts className="flex h-[30rem] max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl" initialFocus={body}
        finalFocus={() => helpTrigger.current?.getClientRects().length ? helpTrigger.current : true}
        onKeyDown={event => {
          if (event.key === "Escape" || event.key === "Tab") return;
          // Nothing behind the window acts on keys typed in it.
          event.stopPropagation();
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || isComposingKey(event.nativeEvent)) return;
          event.preventDefault();
          if (!event.repeat) (event.target as Element).closest("form")?.requestSubmit();
        }}>
        {/* On one line with the close button. */}
        <DialogHeader className="-mt-2 mb-2 h-7 flex-row items-center gap-1 pr-8">
          {id && <Button type="button" variant="ghost" size="icon-sm" className="-ml-1.5" aria-label="Back" onClick={() => setId(undefined)}>
            <ArrowLeft aria-hidden="true" />
          </Button>}
          <DialogTitle>{id ? "Conversation" : "Conversations"}</DialogTitle>
          {status && <span className="ml-auto text-xs text-muted-foreground">{status}</span>}
        </DialogHeader>
        {/* Arrows move along the list: on a Mac, Tab can skip buttons. */}
        <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col gap-3 outline-none" onKeyDown={event => {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (id || !step || (event.target as Element).closest("form")) return;
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("li button"));
          if (!rows.length) return;
          event.preventDefault();
          const next = rows.indexOf(document.activeElement as HTMLElement) + step;
          rows[Math.max(0, Math.min(next, rows.length - 1))].focus();
        }}>
          {id ? <FeedbackConversation key={id} id={id} /> : <FeedbackMessageList onOpen={setId} codeSent={codeSent} onCodeSent={() => setCodeSent(true)} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
