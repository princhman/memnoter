// In-app bug reports and feedback. Only what the user typed or attached is sent,
// with the app version and system.
import { Store } from "@tanstack/react-store";
import { IS_IOS, IS_IPAD, IS_LINUX, IS_MAC, IS_WINDOWS } from "@/lib/platform";

export type FeedbackKind = "bug" | "idea";

const endpoint = import.meta.env.VITE_FEEDBACK_URL || "https://feedback.memnoter.com/api/feedback";

export const system = IS_IPAD ? "iPadOS" : IS_IOS ? "iOS" : IS_MAC ? "macOS"
  : IS_WINDOWS ? "Windows" : IS_LINUX ? "Linux" : "Unknown";

const messageLimit = 5000;
const screenshotLimit = 5_000_000;
const videoLimit = 50 * 1024 * 1024;

export type Screenshot = { type: "image/png" | "image/jpeg"; url: string };
export type Video = { type: "video/mp4" | "video/quicktime" | "video/webm"; file: File };

export type FeedbackDraft = {
  message: string;
  email: string;
  screenshot: Screenshot | null;
  video: Video | null;
  /** The server has everything but the video, which is all that is left to send. */
  reported: boolean;
  /** How much of the video is up, from 0 to 1, while it uploads. */
  progress: number | null;
  /** What the last attempt sent, under which id, so that an unchanged retry is not a second report. */
  attempt: { id: string; message: string; email: string; screenshot: string | undefined } | null;
  sending: boolean;
  /** Why the last attempt failed. Once `reported`, why the video did, and possibly empty. */
  error: string | null;
};

const emptyDraft: FeedbackDraft = {
  message: "", email: "", screenshot: null, video: null, reported: false, progress: null, attempt: null, sending: false, error: null,
};

// In memory only: a draft survives closing the window, not quitting the app.
export const feedbackDrafts = new Store<Record<FeedbackKind, FeedbackDraft>>({ bug: emptyDraft, idea: emptyDraft });

export function editFeedbackDraft(kind: FeedbackKind, changes: Partial<FeedbackDraft>) {
  feedbackDrafts.setState(drafts => ({ ...drafts, [kind]: { ...drafts[kind], ...changes } }));
}

const videoTypes: Record<string, Video["type"]> = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };

// Some systems report no type, or their own name for one, so the extension decides then.
function videoType(file: File) {
  return Object.values(videoTypes).find(type => type === file.type)
    ?? videoTypes[file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase()];
}

export const isAttachable = (file: File) => /^(image|video)\//.test(file.type) || !!videoType(file);

/** The draft change that attaching this file makes. Rejects with the reason it cannot be attached. */
export function readAttachment(file: File): Promise<Partial<FeedbackDraft>> {
  const type = file.type;
  if (type !== "image/png" && type !== "image/jpeg") {
    const video = videoType(file);
    if (!video) return Promise.reject(new Error("Use a PNG, JPEG, MP4, MOV or WebM file."));
    if (file.size > videoLimit) return Promise.reject(new Error("That video is over 50 MB. Record a shorter one."));
    return Promise.resolve({ video: { type: video, file } });
  }
  if (file.size > screenshotLimit) return Promise.reject(new Error("That image is over 5 MB."));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ screenshot: { type, url: reader.result as string } });
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(file);
  });
}

/** Resolves with why the report was not saved, or nothing once it is. */
async function postReport(kind: FeedbackKind, id: string, draft: FeedbackDraft, version: string | undefined) {
  const email = draft.email.trim();
  const { screenshot } = draft;
  const problem = navigator.onLine ? "Could not send. Check your connection." : "You are offline.";
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id, kind, message: draft.message.trim(),
        email: email || undefined,
        app: { version: (version ?? "unknown").slice(0, 40), platform: system },
        screenshot: screenshot ? { type: screenshot.type, data: screenshot.url.slice(screenshot.url.indexOf(",") + 1) } : undefined,
      }),
      signal: AbortSignal.timeout(screenshot ? 60_000 : 20_000),
    });
    const body = await response.json().catch(() => null) as { ok?: unknown; error?: unknown } | null;
    // Anything else, such as a sign-in page on public Wi-Fi, has not saved it.
    if (response.status === 201 && body?.ok === true) return;
    return typeof body?.error === "string" && body.error ? body.error : "Could not send. Try again later.";
  } catch (error) {
    console.error("Could not send feedback:", error);
    return problem;
  }
}

/** Resolves with why the video did not upload, or nothing once it has. */
function uploadVideo(id: string, video: Video, signal: AbortSignal, onProgress: (progress: number) => void) {
  return new Promise<string | undefined>(resolve => {
    if (signal.aborted) return resolve("");
    // fetch cannot report how much of a body has been sent.
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    let stalled = false;
    let timer: ReturnType<typeof setTimeout>;
    // No limit on the whole upload, only on how long it may make no progress.
    const wait = (milliseconds: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => { stalled = true; abort(); }, milliseconds);
    };
    const finish = (problem?: string) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolve(problem);
    };
    request.open("PUT", `${endpoint}/${id}/video`);
    request.setRequestHeader("Content-Type", video.type);
    request.upload.onprogress = event => {
      wait(30_000);
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    // The server still has to store it before it answers.
    request.upload.onload = () => { onProgress(1); wait(60_000); };
    request.onload = () => {
      let body: { ok?: unknown; error?: unknown } | null = null;
      try { body = JSON.parse(request.responseText); } catch { /* Not the server's answer. */ }
      if (request.status === 201 && body?.ok === true) finish();
      else finish(typeof body?.error === "string" ? body.error : "");
    };
    request.onerror = () => finish(navigator.onLine ? "Check your connection." : "You are offline.");
    request.onabort = () => finish(stalled ? "The upload stalled." : "");
    signal.addEventListener("abort", abort);
    wait(30_000);
    request.send(video.file);
  });
}

const uploads: Partial<Record<FeedbackKind, AbortController>> = {};

/** Stops a video from uploading. A report on its way still arrives, without it. */
export function cancelVideoUpload(kind: FeedbackKind) {
  uploads[kind]?.abort();
}

/**
 * Sends the report, then its video. A retry after the report arrived sends the video alone.
 * Calls `onSent` once the server has all of it, just before clearing the draft. A failure keeps it.
 */
export async function sendFeedback(kind: FeedbackKind, version: string | undefined, onSent: () => void) {
  const draft = feedbackDrafts.state[kind];
  const message = draft.message.trim();
  if (draft.sending || !message) return;
  if (!draft.reported && message.length > messageLimit) {
    editFeedbackDraft(kind, { error: `Shorten the message to ${messageLimit.toLocaleString("en-US")} characters. It has ${message.length.toLocaleString("en-US")}.` });
    return;
  }
  const content = { message, email: draft.email.trim(), screenshot: draft.screenshot?.url };
  const last = draft.attempt;
  // A changed report takes a new id: the server may already have the old one and drop the
  // change, which is worse than a rare duplicate. The video is not part of the report.
  const unchanged = last && (draft.reported || (last.message === content.message
    && last.email === content.email && last.screenshot === content.screenshot));
  const id = unchanged ? last.id : crypto.randomUUID();
  const cancel = uploads[kind] = new AbortController();
  editFeedbackDraft(kind, { attempt: { id, ...content }, sending: true, error: null });

  if (!draft.reported) {
    const problem = await postReport(kind, id, draft, version);
    if (problem !== undefined) return editFeedbackDraft(kind, { sending: false, error: problem });
  }
  if (draft.video) {
    editFeedbackDraft(kind, { reported: true, progress: 0 });
    const problem = await uploadVideo(id, draft.video, cancel.signal, progress => editFeedbackDraft(kind, { progress }));
    if (problem !== undefined) return editFeedbackDraft(kind, { sending: false, progress: null, error: problem });
  }
  onSent();
  editFeedbackDraft(kind, emptyDraft);
}
