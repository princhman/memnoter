import type { JSONContent } from "@tiptap/core";

const AUDIO_TYPES = {
  mp3: "audio/mpeg", mpga: "audio/mpeg",
  m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac",
  ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
  wav: "audio/wav", wave: "audio/wav", flac: "audio/flac",
  webm: "audio/webm", aif: "audio/aiff", aiff: "audio/aiff",
  caf: "audio/x-caf", amr: "audio/amr", "3gp": "audio/3gpp",
} as const;

const mimeTypes: ReadonlySet<string> = new Set(Object.values(AUDIO_TYPES));
const mimeAliases: Record<string, string> = {
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-flac": "audio/flac",
  "audio/x-aiff": "audio/aiff",
  "audio/opus": "audio/ogg",
  "application/ogg": "audio/ogg",
};

const STORAGE_PREFIX = "image/x-memnoter-audio+";
const ALT_PREFIX = "memnoter-audio:";
const BACK_MEDIA_PREFIX = "memnoter-cloze-back:";

// This invisible text counts as content for v0.2.1's text-only card detection.
export const AUDIO_FALLBACK = "\u2063";
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const audioPickerAccept = [...Object.keys(AUDIO_TYPES).map(ext => "." + ext), ...mimeTypes].join(",");

export function audioMime(name: string, declared = "") {
  const mime = Object.prototype.hasOwnProperty.call(mimeAliases, declared) ? mimeAliases[declared] : declared;
  if (mimeTypes.has(mime)) return mime;
  const ext = name.match(/\.([^.]+)$/)?.[1].toLowerCase();
  return ext && Object.prototype.hasOwnProperty.call(AUDIO_TYPES, ext) ? AUDIO_TYPES[ext as keyof typeof AUDIO_TYPES] : undefined;
}

export function isAudioFile(file: File) {
  return file.type.startsWith("audio/") || !!audioMime(file.name, file.type);
}

export function storedAudioMime(mime: string) {
  // Keep the image prefix so a v0.2.1 Markdown backup still includes the note.
  return STORAGE_PREFIX + mime.slice("audio/".length);
}

export function playbackAudioMime(mime: string) {
  if (!mime.startsWith(STORAGE_PREFIX)) return;
  const actual = "audio/" + mime.slice(STORAGE_PREFIX.length);
  if (mimeTypes.has(actual)) return actual;
}

export function audioExtension(mime: string) {
  const actual = playbackAudioMime(mime);
  return Object.entries(AUDIO_TYPES).find(([, type]) => type === actual)?.[0];
}

export const backMediaAlt = (alt: string) => BACK_MEDIA_PREFIX + alt;
export const isBackMedia = (alt: string) => alt.startsWith(BACK_MEDIA_PREFIX);
export const mediaAlt = (alt: string) => isBackMedia(alt) ? alt.slice(BACK_MEDIA_PREFIX.length) : alt;

export function audioLabel(alt: unknown) {
  if (typeof alt !== "string") return;
  const label = mediaAlt(alt);
  if (!label.startsWith(ALT_PREFIX)) return;
  const match = /^([^:]+):([\s\S]*)$/.exec(label.slice(ALT_PREFIX.length));
  if (!match || !mimeTypes.has("audio/" + match[1])) return;
  return { mime: "audio/" + match[1], name: match[2] || "Audio" };
}

// A recording pasted into a note names its document in `src` and has no
// `fileId`: released apps back such a note up instead of skipping it over a
// file they cannot find.
const RECORDING_SRC = "memnoter-recording:";
export const recordingSrc = (documentId: string) => RECORDING_SRC + documentId;
export const recordingId = (src: unknown) =>
  typeof src === "string" && src.startsWith(RECORDING_SRC) ? src.slice(RECORDING_SRC.length) : undefined;

// Keep existing node types and attributes so an older editor preserves the asset.
export function audioInline(fileId: string | undefined, name: string, mime: string, backOnly = false): JSONContent[] {
  const alt = `${ALT_PREFIX}${mime.slice(6)}:${name}`;
  return [
    { type: "inlineImage", attrs: { fileId, alt: backOnly ? backMediaAlt(alt) : alt } },
    { type: "text", text: AUDIO_FALLBACK },
  ];
}
