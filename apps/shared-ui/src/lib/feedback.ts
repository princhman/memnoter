// The "Contact us" window. Only what the user typed or attached is sent,
// with the app version and system.
import { Store } from "@tanstack/react-store";
import { deviceAuthorization, feedbackEndpoint as endpoint, markSent } from "@/lib/feedback-messages";
import { IS_IOS, IS_IPAD, IS_LINUX, IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { syncStatusStore } from "@/lib/sync/manager";

export const system = IS_IPAD ? "iPadOS" : IS_IOS ? "iOS" : IS_MAC ? "macOS"
  : IS_WINDOWS ? "Windows" : IS_LINUX ? "Linux" : "Unknown";

const messageLimit = 5000;
const screenshotLimit = 5_000_000;
const videoLimit = 50 * 1024 * 1024;

export type Screenshot = { type: "image/png" | "image/jpeg"; url: string };
export type Video = { type: "video/mp4" | "video/quicktime" | "video/webm"; file: File };

export type FeedbackDraft = {
  message: string;
  /** Null until the user edits or clears it, and the default fills the field. */
  email: string | null;
  /** Null the same way. */
  name: string | null;
  screenshot: Screenshot | null;
  video: Video | null;
  /** The server has everything but the video, which is all that is left to send. */
  reported: boolean;
  /** How much of the video is up, from 0 to 1, while it uploads. */
  progress: number | null;
  /** What the last attempt sent, under which id, so that an unchanged retry is not a second message. */
  attempt: { id: string; message: string; email: string; name: string; screenshot: string | undefined } | null;
  sending: boolean;
  /** Why the last attempt failed. Once `reported`, why the video did, and possibly empty. */
  error: string | null;
};

const emptyDraft: FeedbackDraft = {
  message: "", email: null, name: null, screenshot: null, video: null, reported: false, progress: null, attempt: null, sending: false, error: null,
};

// In memory only: a draft survives closing the window, not quitting the app.
export const feedbackDraft = new Store<FeedbackDraft>(emptyDraft);

const emailKey = "memnoter:feedback-email";
const nameKey = "memnoter:feedback-name";

function remembered(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function remember(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
  } catch {
    // The next message starts without it.
  }
}

/** The sync account's address, else the one last sent with from this device. */
export function defaultEmail(account = syncStatusStore.state.account?.email) {
  return account || remembered(emailKey);
}

/** The name last sent with from this device. It is never guessed. */
export const defaultName = () => remembered(nameKey);

export function editFeedbackDraft(changes: Partial<FeedbackDraft>) {
  feedbackDraft.setState(draft => ({ ...draft, ...changes }));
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

/** Resolves with why the message was not saved, or nothing once it is. */
async function postReport(id: string, draft: FeedbackDraft, email: string, name: string, version: string | undefined) {
  const { screenshot } = draft;
  const problem = navigator.onLine ? "Could not send. Check your connection." : "You are offline.";
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json", ...deviceAuthorization() },
      body: JSON.stringify({
        id, message: draft.message.trim(),
        email: email || undefined,
        name: name || undefined,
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

let upload: AbortController | undefined;

/** Stops a video from uploading. A message on its way still arrives, without it. */
export function cancelVideoUpload() {
  upload?.abort();
}

/**
 * Sends the message, then its video. A retry after the message arrived sends the video alone.
 * Calls `onSent` once the server has all of it, just before clearing the draft. A failure keeps it.
 */
export async function sendFeedback(version: string | undefined, onSent: () => void) {
  const draft = feedbackDraft.state;
  const message = draft.message.trim();
  if (draft.sending || !message) return;
  if (!draft.reported && message.length > messageLimit) {
    editFeedbackDraft({ error: `Shorten the message to ${messageLimit.toLocaleString("en-US")} characters. It has ${message.length.toLocaleString("en-US")}.` });
    return;
  }
  const content = {
    message, email: (draft.email ?? defaultEmail()).trim(), name: (draft.name ?? defaultName()).trim(),
    screenshot: draft.screenshot?.url,
  };
  const last = draft.attempt;
  // A changed message takes a new id: the server may already have the old one and drop the
  // change, which is worse than a rare duplicate. The video is not part of what is compared.
  const unchanged = last && (draft.reported || (last.message === content.message
    && last.email === content.email && last.name === content.name && last.screenshot === content.screenshot));
  const id = unchanged ? last.id : crypto.randomUUID();
  const cancel = upload = new AbortController();
  editFeedbackDraft({ attempt: { id, ...content }, sending: true, error: null });

  if (!draft.reported) {
    const problem = await postReport(id, draft, content.email, content.name, version);
    if (problem !== undefined) return editFeedbackDraft({ sending: false, error: problem });
    remember(emailKey, content.email);
    remember(nameKey, content.name);
    markSent();
  }
  if (draft.video) {
    // The fields now show what was sent, whatever the defaults become.
    editFeedbackDraft({
      reported: true, progress: 0,
      email: draft.reported ? draft.email : content.email, name: draft.reported ? draft.name : content.name,
    });
    const problem = await uploadVideo(id, draft.video, cancel.signal, progress => editFeedbackDraft({ progress }));
    if (problem !== undefined) return editFeedbackDraft({ sending: false, progress: null, error: problem });
  }
  onSent();
  editFeedbackDraft(emptyDraft);
}
