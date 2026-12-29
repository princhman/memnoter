import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useSelector } from "@tanstack/react-store";
import { ArrowLeft, Film, Paperclip, Play, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { feedbackEmail } from "@/components/beta-notice";
import { FeedbackConversation, FeedbackMessageList, fieldClass, focusClass, statusLabels } from "@/components/feedback-messages";
import { IconTooltip } from "@/components/icon-tooltip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { openExternalLink } from "@/lib/backend";
import {
  cancelVideoUpload, defaultEmail, defaultName, editFeedbackDraft, feedbackDraft, isAttachable, readAttachment, sendFeedback, system,
  type FeedbackDraft,
} from "@/lib/feedback";
import { feedbackMessages } from "@/lib/feedback-messages";
import { formatKeys, isComposingKey } from "@/lib/shortcuts";
import { syncStatusStore } from "@/lib/sync/manager";

const videoFailedText = "Your message was sent, but the video didn't upload.";

function emailInstead(version: string | undefined, draft: FeedbackDraft) {
  const files = [draft.screenshot && "screenshot", draft.video && "video"].filter(Boolean).join(" and ");
  const attach = files ? `(Please add your ${files} to this email.)\n\n` : "";
  const body = `${draft.message.trim()}\n\n${attach}---\nMemnoter ${version ?? "unknown version"} on ${system}`;
  openExternalLink(`mailto:${feedbackEmail}?subject=Memnoter&body=${encodeURIComponent(body)}`);
}

const attachmentTypes = "image/png,image/jpeg,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";

const fileSize = (bytes: number) => bytes < 1024 * 1024
  ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// A frame of the video where the webview can decode it, else its name and size.
function VideoThumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  const [frame, setFrame] = useState(false);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setUrl(url);
    setFrame(false);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <>
    {/* Clipped while it has no frame, so it cannot cover the buttons beside it. */}
    {url && <span className={frame ? "relative flex" : "absolute size-0 overflow-hidden opacity-0"}>
      <video src={url} muted playsInline preload="auto" aria-label="Video preview"
        className="h-10 w-auto max-w-20 rounded-md bg-muted object-contain p-1"
        onLoadedMetadata={event => { event.currentTarget.currentTime = Math.min(0.1, event.currentTarget.duration); }}
        onLoadedData={event => setFrame(event.currentTarget.videoWidth > 0)} />
      {/* Tells it apart from the screenshot beside it. */}
      <Play aria-hidden="true" className="absolute inset-0 m-auto size-5 rounded-full bg-black/60 fill-current p-1 text-white" />
    </span>}
    {!frame && <span className="flex min-w-0 items-center gap-2 text-xs">
      <Film aria-hidden="true" className="size-4 shrink-0" />
      <span className="max-w-28 truncate">{file.name}</span>
      <span className="shrink-0 text-muted-foreground">{fileSize(file.size)}</span>
    </span>}
  </>;
}

function RemoveAttachment({ name, disabled, onClick }: { name: string; disabled: boolean; onClick: () => void }) {
  return <IconTooltip label={`Remove ${name}`}>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${name}`} disabled={disabled} onClick={onClick}>
      <Trash2 aria-hidden="true" />
    </Button>
  </IconTooltip>;
}

type View = { name: "write" } | { name: "messages" } | { name: "conversation"; id: string };

export function FeedbackDialog({ open, onClose, version, helpTrigger }: {
  open: boolean;
  onClose: () => void;
  version: string | undefined;
  helpTrigger: RefObject<HTMLButtonElement | null>;
}) {
  const current = useSelector(feedbackDraft, draft => draft);
  // Sending clears the draft as the window closes, which must not blank it mid-animation.
  const held = useRef(current);
  if (open) held.current = current;
  const draft = held.current;
  const account = useSelector(syncStatusStore, sync => sync.account?.email);
  const [view, setView] = useState<View>({ name: "write" });
  // It opens on a new message, and keeps what it shows while it closes.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setView({ name: "write" });
  }
  const writing = view.name === "write";
  const viewName = useRef(view.name);
  viewName.current = view.name;
  const sent = useSelector(feedbackMessages, state => state.sent);
  const unread = useSelector(feedbackMessages, state => state.unread);
  const conversationId = view.name === "conversation" ? view.id : undefined;
  const conversationStatus = useSelector(feedbackMessages, state => {
    const status = conversationId ? state.conversations[conversationId]?.data?.status : undefined;
    return status && statusLabels[status];
  });
  const messages = useRef<HTMLDivElement>(null);
  // Focus follows the view, as the control that changed it is gone.
  const focused = useRef<string>("write");
  useEffect(() => {
    const key = conversationId ?? view.name;
    if (focused.current === key) return;
    focused.current = key;
    (view.name === "write" ? messageField.current : messages.current)?.focus();
  }, [view.name, conversationId]);
  // The message is with the server, and only the video is still to go.
  const videoFailed = draft.reported && !draft.sending;
  const locked = draft.sending || draft.reported;
  const [fileProblem, setFileProblem] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const messageField = useRef<HTMLTextAreaElement | null>(null);
  // A restored draft continues where it ended.
  const attachMessageField = useCallback((field: HTMLTextAreaElement | null) => {
    messageField.current = field;
    field?.setSelectionRange(field.value.length, field.value.length);
  }, []);
  const shown = useRef(open);
  shown.current = open;

  const attach = useCallback(async (files: File[]) => {
    const { sending, reported } = feedbackDraft.state;
    if (sending || reported) return;
    let problem: string | undefined;
    for (const file of files) {
      try { editFeedbackDraft(await readAttachment(file)); }
      catch (error) { problem = (error as Error).message; }
    }
    setFileProblem(problem);
  }, []);

  useEffect(() => {
    if (!open) return;
    setFileProblem(undefined);
    // A file dropped anywhere is an attachment. It must not reach the note
    // behind the window, or make the webview open the file.
    const receive = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "drop" || viewName.current !== "write") return;
      void attach(Array.from(event.dataTransfer.files));
    };
    window.addEventListener("dragover", receive, true);
    window.addEventListener("drop", receive, true);
    return () => {
      window.removeEventListener("dragover", receive, true);
      window.removeEventListener("drop", receive, true);
    };
  }, [open, attach]);

  async function send() {
    await sendFeedback(version, () => {
      if (shown.current && viewName.current === "write") onClose();
      toast.success("Thank you, your message was sent");
    });
    // Closed before it finished, so the window cannot say what went wrong.
    if (shown.current) return;
    const { reported, error } = feedbackDraft.state;
    if (reported) toast.error(videoFailedText, { description: "It is kept under Help." });
    else if (error) toast.error("Your message was not sent", { description: "It is kept under Help." });
  }

  function close() {
    cancelVideoUpload();
    onClose();
  }

  const uploading = draft.sending && draft.progress !== null;
  const problem = fileProblem ?? (videoFailed ? videoFailedText : uploading ? undefined : draft.error ?? undefined);
  const status = problem ?? (uploading ? "Message sent. Closing cancels the video." : "Includes app version and system");
  // The tooltip has what the line leaves out: the values sent, or why the video failed.
  // It stays away when it would only repeat the line.
  const detail = fileProblem ?? ((videoFailed ? draft.error || videoFailedText : problem)
    ?? `Memnoter ${version ?? "unknown"} on ${system}`);

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent data-holds-shortcuts className="sm:max-w-md" initialFocus={messageField} showCloseButton={!videoFailed || !writing}
        finalFocus={() => helpTrigger.current?.getClientRects().length ? helpTrigger.current : true}
        onKeyDown={event => {
          if (event.key === "Escape" || event.key === "Tab") return;
          // Nothing behind the window acts on keys typed in it.
          event.stopPropagation();
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || isComposingKey(event.nativeEvent)) return;
          event.preventDefault();
          if (event.repeat) return;
          ((event.target as Element).closest("form") ?? (writing ? form.current : null))?.requestSubmit();
        }}
        onPaste={event => {
          // Copied text often carries a picture of itself, so keep the text. A
          // copied video file comes with its name as text, so take the video.
          const text = event.clipboardData.types.includes("text/plain");
          const files = Array.from(event.clipboardData.files).filter(file => isAttachable(file) && !(text && file.type.startsWith("image/")));
          if (!files.length || !writing) return;
          event.preventDefault();
          void attach(files);
        }}>
        {/* On one line with the close button. */}
        <DialogHeader className="-mt-2 mb-2 h-7 flex-row items-center gap-1 pr-8">
          {!writing && <Button type="button" variant="ghost" size="icon-sm" className="-ml-1.5" aria-label="Back"
            onClick={() => setView(view.name === "conversation" ? { name: "messages" } : { name: "write" })}>
            <ArrowLeft aria-hidden="true" />
          </Button>}
          <DialogTitle>{writing ? "Contact us" : view.name === "messages" ? "Your messages" : "Your message"}</DialogTitle>
          {writing && sent && <Button type="button" variant="ghost" size="sm" className="ml-auto text-muted-foreground"
            aria-description={unread ? "New answer" : undefined} onClick={() => setView({ name: "messages" })}>
            {unread && <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />}
            Your messages
          </Button>}
          {conversationStatus && <span className="ml-auto text-xs text-muted-foreground">{conversationStatus}</span>}
        </DialogHeader>
        {/* The other views take the form's size, so the window stays as it is. */}
        <div className="relative min-w-0">
        {!writing && <div ref={messages} tabIndex={-1} className="absolute inset-0 flex flex-col gap-3 outline-none">
          {view.name === "conversation"
            ? <FeedbackConversation key={view.id} id={view.id} />
            : <FeedbackMessageList onOpen={id => setView({ name: "conversation", id })} />}
        </div>}
        <form ref={form} className={`flex flex-col gap-3 ${writing ? "" : "invisible **:transition-none"}`} onSubmit={event => {
          event.preventDefault();
          setFileProblem(undefined);
          void send();
        }}>
          <div className="flex flex-col gap-2">
            <textarea ref={attachMessageField} aria-label="Message" required value={draft.message} readOnly={locked}
              placeholder="What happened, or what would you like to see?"
              className={`h-32 w-full resize-none p-2.5 ${fieldClass}`}
              onChange={event => editFeedbackDraft({ message: event.target.value })} />
            <div className="flex flex-col gap-2 sm:flex-row">
              {/* Not filled in by the system, which would guess the name of whoever owns the computer. */}
              <Input aria-label="Name (optional)" autoComplete="off" maxLength={80} value={draft.name ?? defaultName()}
                readOnly={locked} placeholder="Name (optional)" className={`sm:flex-[2] ${fieldClass}`}
                onChange={event => editFeedbackDraft({ name: event.target.value })} />
              <Input aria-label="Email (optional)" type="email" autoComplete="email" maxLength={254} value={draft.email ?? defaultEmail(account)}
                readOnly={locked} placeholder="Email (optional)" className={`sm:flex-[3] ${fieldClass}`}
                onChange={event => editFeedbackDraft({ email: event.target.value })} />
            </div>
            <p className="text-xs text-muted-foreground">Answers appear here, and by email if you leave one.</p>
          </div>
          <div className="flex flex-col">
            {/* One row of one height, so attaching and removing move nothing. */}
            <div className="flex h-10 items-center gap-3">
              <input ref={filePicker} type="file" hidden multiple accept={attachmentTypes} onChange={event => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void attach(files);
              }} />
              {draft.screenshot && <div className="flex shrink-0 items-center gap-1">
                <img src={draft.screenshot.url} alt="Screenshot preview"
                  className="h-10 w-auto max-w-20 rounded-md bg-muted object-contain p-1" />
                <RemoveAttachment name="screenshot" disabled={locked} onClick={() => {
                  editFeedbackDraft({ screenshot: null });
                  messageField.current?.focus();
                }} />
              </div>}
              {draft.video && <div className="flex min-w-0 items-center gap-1">
                <VideoThumbnail file={draft.video.file} />
                {/* After the message is sent, removing the video starts a new one. */}
                <RemoveAttachment name="video" disabled={draft.sending} onClick={() => {
                  editFeedbackDraft(draft.reported
                    ? { message: "", email: null, name: null, screenshot: null, video: null, reported: false, attempt: null, error: null }
                    : { video: null });
                  messageField.current?.focus();
                }} />
              </div>}
              {!(draft.screenshot && draft.video) && <Button type="button" variant="ghost" disabled={locked}
                className={`shrink-0 text-muted-foreground ${draft.screenshot || draft.video ? "" : "-ml-2.5"}`}
                onClick={() => filePicker.current?.click()}>
                <Paperclip aria-hidden="true" />
                {draft.screenshot ? "Add video" : draft.video ? "Add screenshot" : "Add screenshot or video"}
              </Button>}
            </div>
            {/* Keeps its line once a video is attached, so nothing moves. */}
            <p className={`text-xs text-muted-foreground ${draft.video ? "invisible" : ""}`}>
              A video is very helpful for understanding what went wrong.
            </p>
          </div>
          <DialogFooter className="flex-row flex-wrap items-center justify-end sm:flex-nowrap">
            {/* Everything the window has to say goes here, so it never grows. */}
            <IconTooltip label={detail} side="top" disabled={detail === status}>
              <p tabIndex={detail === status ? undefined : 0} role={problem ? "alert" : "status"}
                className={`mr-auto line-clamp-2 w-full min-w-0 rounded-sm text-xs sm:w-auto ${focusClass} ${problem ? "text-destructive" : "text-muted-foreground"}`}>
                {status}
                {videoFailed && draft.error && <span className="sr-only"> {draft.error}</span>}
              </p>
            </IconTooltip>
            {videoFailed ? <Button type="button" variant="ghost" onClick={close}>Close</Button>
              : draft.error && <IconTooltip label="Attachments need adding by hand" disabled={!draft.screenshot && !draft.video}>
                <Button type="button" variant="ghost" onClick={() => emailInstead(version, draft)}>Email instead</Button>
              </IconTooltip>}
            <IconTooltip label={videoFailed ? "Retry" : "Send"} hint={formatKeys("Mod-Enter")}>
              {/* aria-disabled keeps focus on the button while it sends. */}
              <Button type="submit" className="min-w-32 tabular-nums aria-disabled:opacity-70" disabled={!draft.message.trim()}
                aria-disabled={draft.sending || undefined}>
                {!draft.sending ? (videoFailed ? "Retry" : "Send")
                  : draft.progress === null ? "Sending…" : `Uploading ${Math.floor(draft.progress * 100)}%`}
              </Button>
            </IconTooltip>
          </DialogFooter>
        </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
