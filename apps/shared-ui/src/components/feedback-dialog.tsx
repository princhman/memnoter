import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { useSelector } from "@tanstack/react-store";
import { Film, Play, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { feedbackEmail } from "@/components/beta-notice";
import { IconTooltip } from "@/components/icon-tooltip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { openExternalLink } from "@/lib/backend";
import {
  cancelVideoUpload, editFeedbackDraft, feedbackDrafts, isAttachable, readAttachment, sendFeedback, system,
  type FeedbackDraft, type FeedbackKind,
} from "@/lib/feedback";
import { formatKeys, isComposingKey } from "@/lib/shortcuts";

const copy = {
  bug: {
    title: "Report a bug",
    placeholder: "What happened, and what did you expect?",
    videoHint: "A video is very helpful for understanding what went wrong.",
    sent: "Thank you, your report was sent",
    videoFailed: "Your report was sent, but the video didn't upload.",
    uploading: "Report sent. Closing cancels the video.",
    unsent: "Your bug report was not sent",
  },
  idea: {
    title: "Send feedback",
    placeholder: "What would make Memnoter better?",
    videoHint: undefined,
    sent: "Thank you, your feedback was sent",
    videoFailed: "Your feedback was sent, but the video didn't upload.",
    uploading: "Feedback sent. Closing cancels the video.",
    unsent: "Your feedback was not sent",
  },
};

function emailInstead(kind: FeedbackKind, version: string | undefined, draft: FeedbackDraft) {
  const files = [draft.screenshot && "screenshot", draft.video && "video"].filter(Boolean).join(" and ");
  const attach = files ? `(Please add your ${files} to this email.)\n\n` : "";
  const body = `${draft.message.trim()}\n\n${attach}---\nMemnoter ${version ?? "unknown version"} on ${system}`;
  const subject = kind === "bug" ? `subject=${encodeURIComponent("Bug report")}&` : "";
  openExternalLink(`mailto:${feedbackEmail}?${subject}body=${encodeURIComponent(body)}`);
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
        className="h-12 w-auto max-w-24 rounded-md bg-muted object-contain p-1"
        onLoadedMetadata={event => { event.currentTarget.currentTime = Math.min(0.1, event.currentTarget.duration); }}
        onLoadedData={event => setFrame(event.currentTarget.videoWidth > 0)} />
      {/* Tells it apart from the screenshot beside it. */}
      <Play aria-hidden="true" className="absolute inset-0 m-auto size-5 rounded-full bg-black/60 fill-current p-1 text-white" />
    </span>}
    {!frame && <span className="flex min-w-0 items-center gap-2 text-xs">
      <Film aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0">
        <span className="block max-w-28 truncate">{file.name}</span>
        <span className="block text-muted-foreground">{fileSize(file.size)}</span>
      </span>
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

export function FeedbackDialog({ kind, open, onClose, version, helpTrigger }: {
  kind: FeedbackKind;
  open: boolean;
  onClose: () => void;
  version: string | undefined;
  helpTrigger: RefObject<HTMLButtonElement | null>;
}) {
  const id = useId();
  const current = useSelector(feedbackDrafts, drafts => drafts[kind]);
  // Sending clears the draft as the window closes, which must not blank it mid-animation.
  const held = useRef(current);
  if (open) held.current = current;
  const draft = held.current;
  // The report is with the server, and only the video is still to go.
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
  const shown = useRef<FeedbackKind>(undefined);
  shown.current = open ? kind : undefined;

  const attach = useCallback(async (files: File[]) => {
    const { sending, reported } = feedbackDrafts.state[kind];
    if (sending || reported) return;
    let problem: string | undefined;
    for (const file of files) {
      try { editFeedbackDraft(kind, await readAttachment(file)); }
      catch (error) { problem = (error as Error).message; }
    }
    setFileProblem(problem);
  }, [kind]);

  useEffect(() => {
    if (!open) return;
    setFileProblem(undefined);
    // A file dropped anywhere is an attachment. It must not reach the note
    // behind the window, or make the webview open the file.
    const receive = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "drop") return;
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
    await sendFeedback(kind, version, () => {
      if (shown.current === kind) onClose();
      toast.success(copy[kind].sent);
    });
    // Closed before it finished, so the window cannot say what went wrong.
    if (shown.current === kind) return;
    const { reported, error } = feedbackDrafts.state[kind];
    if (reported) toast.error(copy[kind].videoFailed, { description: "It is kept under Help." });
    else if (error) toast.error(copy[kind].unsent, { description: "It is kept under Help." });
  }

  function close() {
    cancelVideoUpload(kind);
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent data-holds-shortcuts className="sm:max-w-md" initialFocus={messageField} showCloseButton={!videoFailed}
        finalFocus={() => helpTrigger.current?.getClientRects().length ? helpTrigger.current : true}
        onKeyDown={event => {
          if (event.key === "Escape" || event.key === "Tab") return;
          // Nothing behind the window acts on keys typed in it.
          event.stopPropagation();
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || isComposingKey(event.nativeEvent)) return;
          event.preventDefault();
          if (!event.repeat) form.current?.requestSubmit();
        }}
        onPaste={event => {
          // Copied text often carries a picture of itself, so keep the text. A
          // copied video file comes with its name as text, so take the video.
          const text = event.clipboardData.types.includes("text/plain");
          const files = Array.from(event.clipboardData.files).filter(file => isAttachable(file) && !(text && file.type.startsWith("image/")));
          if (!files.length) return;
          event.preventDefault();
          void attach(files);
        }}>
        <form ref={form} className="flex flex-col gap-4" onSubmit={event => {
          event.preventDefault();
          void send();
        }}>
          <DialogHeader><DialogTitle>{copy[kind].title}</DialogTitle></DialogHeader>
          <FieldGroup>
            <Field>
              <Label htmlFor={`${id}-message`}>Message</Label>
              <textarea id={`${id}-message`} ref={attachMessageField} required value={draft.message} readOnly={locked}
                placeholder={copy[kind].placeholder}
                className="h-32 w-full resize-none rounded-lg bg-muted p-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring"
                onChange={event => editFeedbackDraft(kind, { message: event.target.value })} />
            </Field>
            <Field>
              <Label htmlFor={`${id}-email`}>Email (optional)</Label>
              <Input id={`${id}-email`} type="email" autoComplete="email" maxLength={254} value={draft.email}
                readOnly={locked} aria-describedby={`${id}-email-hint`}
                onChange={event => editFeedbackDraft(kind, { email: event.target.value })} />
              <p id={`${id}-email-hint`} className="text-xs text-muted-foreground">Only used to reply to you.</p>
            </Field>
            <Field aria-labelledby={`${id}-files`}>
              <Label id={`${id}-files`}>Screenshot or video (optional)</Label>
              {copy[kind].videoHint && <p className="text-xs text-muted-foreground">{copy[kind].videoHint}</p>}
              {/* One row of one height, so attaching and removing move nothing. */}
              <div className="flex h-12 items-center gap-3">
                <input ref={filePicker} type="file" hidden multiple accept={attachmentTypes} onChange={event => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void attach(files);
                }} />
                {draft.screenshot && <div className="flex shrink-0 items-center gap-1">
                  <img src={draft.screenshot.url} alt="Screenshot preview"
                    className="h-12 w-auto max-w-24 rounded-md bg-muted object-contain p-1" />
                  <RemoveAttachment name="screenshot" disabled={locked} onClick={() => {
                    editFeedbackDraft(kind, { screenshot: null });
                    messageField.current?.focus();
                  }} />
                </div>}
                {draft.video && <div className="flex min-w-0 shrink-0 items-center gap-1">
                  <VideoThumbnail file={draft.video.file} />
                  {/* After the report is sent, removing the video starts a new one. */}
                  <RemoveAttachment name="video" disabled={draft.sending} onClick={() => {
                    editFeedbackDraft(kind, draft.reported
                      ? { message: "", email: "", screenshot: null, video: null, reported: false, attempt: null, error: null }
                      : { video: null });
                    messageField.current?.focus();
                  }} />
                </div>}
                {!locked && !(draft.screenshot && draft.video) && <Button type="button" variant="outline"
                  onClick={() => filePicker.current?.click()}>
                  {draft.screenshot ? "Add video" : draft.video ? "Add screenshot" : "Add files"}
                </Button>}
                <p role="status" className="min-w-0 text-xs text-muted-foreground">
                  {fileProblem ? <span className="text-destructive">{fileProblem}</span>
                    : videoFailed ? draft.error
                    : draft.error && (draft.screenshot || draft.video) ? "Email can't carry files. Add them by hand."
                    : !draft.screenshot && !draft.video && "Or paste or drop them here."}
                </p>
              </div>
            </Field>
          </FieldGroup>
          <p className="text-xs text-muted-foreground">
            Also sends the app version ({version ?? "unknown"}) and system ({system}).
          </p>
          <DialogFooter className="-mt-2 flex-row items-center justify-end">
            {draft.sending && draft.progress !== null
              ? <p className="mr-auto min-w-0 text-xs text-muted-foreground">{copy[kind].uploading}</p>
              : <p role="alert" className="mr-auto min-w-0 text-xs text-destructive">
                {videoFailed ? copy[kind].videoFailed : draft.error}
              </p>}
            {videoFailed ? <Button type="button" variant="ghost" onClick={close}>Close</Button>
              : draft.error && <Button type="button" variant="ghost" onClick={() => emailInstead(kind, version, draft)}>
                Email instead
              </Button>}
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
      </DialogContent>
    </Dialog>
  );
}
