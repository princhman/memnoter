import type { Config } from "./config";
import { notConnected, parseName, RequestError } from "./http";
import { derivedUuid, isUuid } from "./identity";
import { getLinear, LinearError, type Linear } from "./linear/client";
import { uploadToLinear } from "./linear/upload";
import { inlineCode, issueTitle, quote } from "./markdown";
import { saveMessage } from "./message";

const PLATFORMS = ["macOS", "Windows", "Linux", "iOS", "iPadOS", "Unknown"];
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
// Base64 of the largest screenshot, a 5000 character message and the other fields.
export const MAX_FEEDBACK_BYTES = Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4 + 64 * 1024;

const SIGNATURES: Record<string, number[]> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/jpeg": [0xff, 0xd8, 0xff],
};

export interface Feedback {
  id: string;
  message: string;
  email: string | null;
  name: string | null;
  app: { version: string; platform: string };
  screenshot: { type: string; bytes: Uint8Array<ArrayBuffer> } | null;
}

/** Derived, so a client cannot aim its id at an issue that already exists. */
export const feedbackIssueId = (config: Config, id: string) =>
  derivedUuid(config.identitySecret, "feedback-issue", id);

const invalid = (message: string) => new RequestError(400, message);

function parseScreenshot(value: unknown): Feedback["screenshot"] {
  if (value === undefined || value === null) return null;
  const { type, data } = value as { type?: unknown; data?: unknown };
  if (typeof type !== "string" || !Object.hasOwn(SIGNATURES, type)) {
    throw invalid("The screenshot must be a PNG or JPEG image.");
  }
  if (typeof data !== "string" || !data) throw invalid("The screenshot could not be read.");
  const tooLarge = () => new RequestError(413, "The screenshot must be 5 MB or smaller.");
  if (data.length > Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4) throw tooLarge();
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw invalid("The screenshot could not be read.");
  }
  const bytes = new Uint8Array(Buffer.from(data, "base64"));
  if (bytes.length > MAX_SCREENSHOT_BYTES) throw tooLarge();
  if (!SIGNATURES[type].every((byte, index) => bytes[index] === byte)) {
    throw invalid("The screenshot must be a PNG or JPEG image.");
  }
  return { type, bytes };
}

export function parseFeedback(body: Record<string, unknown>): Feedback {
  const { id, message, email, name, app, screenshot } = body;
  if (!isUuid(id)) throw invalid("The feedback is missing its id.");
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) throw invalid("Write a message first.");
  if (text.length > 5000) throw invalid("Keep the message under 5000 characters.");
  if (email !== undefined && email !== null && (typeof email !== "string" || email.length > 254)) {
    throw invalid("Keep the email address under 254 characters.");
  }
  const called = parseName(name);
  const { version, platform } = (app ?? {}) as { version?: unknown; platform?: unknown };
  if (typeof version !== "string" || version.length > 40 || typeof platform !== "string" || !PLATFORMS.includes(platform)) {
    throw invalid("The app details are not valid.");
  }
  return {
    id: id.toLowerCase(),
    message: text,
    email: typeof email === "string" && email.trim() ? email.trim() : null,
    name: called || null,
    app: { version, platform },
    screenshot: parseScreenshot(screenshot),
  };
}

async function screenshotMarkdown(linear: Linear, screenshot: NonNullable<Feedback["screenshot"]>) {
  try {
    const extension = screenshot.type === "image/png" ? "png" : "jpg";
    const { type, bytes } = screenshot;
    const url = await uploadToLinear(linear, { name: `screenshot.${extension}`, type, size: bytes.length, body: bytes });
    return `![Screenshot](${url})`;
  } catch (error) {
    console.error(error instanceof LinearError ? error.message : "Screenshot upload failed");
    return "A screenshot was attached, but it could not be uploaded.";
  }
}

/** Returns the reply thread made for it, if any. `inApp` is true when the app can show answers. */
export async function saveFeedback(config: Config, feedback: Feedback, inApp = false) {
  const linear = await getLinear();
  if (!linear) throw notConnected();
  const message = quote(feedback.message);
  const app = `**App:** ${inlineCode(feedback.app.version) || "unknown"} on ${feedback.app.platform}`;

  const issueId = feedbackIssueId(config, feedback.id);
  const threadId = await saveMessage(linear, config, {
    issueId,
    inApp,
    title: issueTitle(feedback.message),
    email: feedback.email,
    name: feedback.name ?? "",
    description: async (files) => {
      const screenshot = feedback.screenshot && (await screenshotMarkdown(linear, feedback.screenshot));
      // Named with its ending, which tells the app what it is.
      const url = /^!\[Screenshot\]\((.+)\)$/.exec(screenshot || "")?.[1];
      if (url) files.push(`[screenshot.${feedback.screenshot!.type === "image/png" ? "png" : "jpg"}](${url})`);
      return [message, app, feedback.name ? `**Name:** ${inlineCode(feedback.name)} (not verified)` : null, screenshot];
    },
    request: [message, app, feedback.email ? `Email (unverified): ${inlineCode(feedback.email)}` : null],
  });
  return threadId ? { threadId, issueId } : null;
}
