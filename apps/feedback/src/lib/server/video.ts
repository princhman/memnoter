import { randomUUID } from "node:crypto";
import { graphql } from "../../gql";
import type { Config } from "./config";
import { feedbackIssueId } from "./feedback";
import { notConnected, RequestError } from "./http";
import { RECORDING } from "./conversations/view";
import { derivedUuid, isUuid } from "./identity";
import { getLinear, type Linear } from "./linear/client";
import { uploadToLinear } from "./linear/upload";
import { discard, passThrough, peek, type Reader } from "./upload-stream";
import { claimVideo, finishVideo, releaseVideo, renewVideo } from "./video-claim";

const MAX_AGE_MS = 60 * 60 * 1000;

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  signature.every((byte, index) => bytes[at + index] === byte);
const isIsoMedia = (head: Uint8Array) => startsWith(head, [0x66, 0x74, 0x79, 0x70], 4); // "ftyp"

const TYPES: Record<string, { extension: string; matches: (head: Uint8Array) => boolean }> = {
  "video/mp4": { extension: "mp4", matches: isIsoMedia },
  "video/quicktime": { extension: "mov", matches: isIsoMedia },
  "video/webm": { extension: "webm", matches: (head) => startsWith(head, [0x1a, 0x45, 0xdf, 0xa3]) },
};

const VideoTarget = graphql(`
  query VideoTarget($filter: IssueFilter) {
    issues(filter: $filter, first: 1) {
      nodes {
        createdAt
      }
    }
  }
`);

const VideoComment = graphql(`
  query VideoComment($filter: CommentFilter) {
    comments(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

// A comment, so nothing anyone has written in the description is overwritten.
const VideoCommentCreate = graphql(`
  mutation VideoCommentCreate($input: CommentCreateInput!) {
    commentCreate(input: $input) {
      success
    }
  }
`);

const commented = async (linear: Linear, id: string) =>
  (await linear(VideoComment, { filter: { id: { eq: id } } })).comments.nodes.length > 0;

const notAVideo = () => new RequestError(415, "The recording must be an MP4, MOV or WebM video.");

/** Checked from the headers alone, before anything is read or looked up. */
export function videoHeaders(config: Config, headers: Headers) {
  const type = (headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (!Object.hasOwn(TYPES, type)) throw notAVideo();
  const length = headers.get("Content-Length");
  if (length === null) throw new RequestError(411, "The size of the video is missing.");
  const size = Number(length);
  if (!/^\d+$/.test(length) || size === 0) throw new RequestError(400, "The video is empty.");
  if (size > config.maxVideoMb * 1024 * 1024) {
    throw new RequestError(413, `The video must be ${config.maxVideoMb} MB or smaller.`);
  }
  return { type, size };
}

export async function saveVideo(config: Config, feedbackId: string, request: Request) {
  const { type, size } = videoHeaders(config, request.headers);
  if (!request.body) throw new RequestError(400, "The video is empty.");
  const reader: Reader = request.body.getReader();
  try {
    await attachVideo(config, feedbackId, { type, size, reader });
  } finally {
    await discard(reader, size);
  }
}

async function attachVideo(
  config: Config,
  feedbackId: string,
  { type, size, reader }: { type: string; size: number; reader: Reader },
) {
  const unknown = () => new RequestError(404, "This feedback can no longer take a video.");
  if (!isUuid(feedbackId)) throw unknown();
  const linear = await getLinear();
  if (!linear) throw notConnected();

  // Only issues made by the feedback endpoint have these ids.
  const id = feedbackId.toLowerCase();
  const issueId = feedbackIssueId(config, id);
  const [issue] = (
    await linear(VideoTarget, { filter: { id: { eq: issueId }, team: { key: { eq: config.teamKey! } } } })
  ).issues.nodes;
  if (!issue || !(Date.now() - Date.parse(String(issue.createdAt)) < MAX_AGE_MS)) throw unknown();

  const holder = randomUUID();
  const claim = await claimVideo(issueId, holder);
  if (claim === "done") return;
  if (claim === "busy") throw new RequestError(503, "This video is already uploading. Try again shortly.");

  try {
    const commentId = derivedUuid(config.identitySecret, "feedback-video", id);
    // Linear is the record of success, should the claim ever be lost.
    if (await commented(linear, commentId)) {
      await finishVideo(issueId, holder);
      return;
    }

    const { chunks, head } = await peek(reader, 12);
    if (!TYPES[type].matches(head)) throw notAVideo();

    const cutShort = () => new RequestError(400, "The video did not arrive complete. Try again.");
    const url = await uploadToLinear(linear, {
      name: `recording.${TYPES[type].extension}`,
      type,
      size,
      body: passThrough(reader, chunks, size, { cutShort, alive: () => renewVideo(issueId, holder) }),
    });

    try {
      await linear(VideoCommentCreate, {
        input: { id: commentId, issueId, body: `${RECORDING}\n\n![recording.${TYPES[type].extension}](${url})` },
      });
    } catch (error) {
      if (!(await commented(linear, commentId))) throw error;
    }
    await finishVideo(issueId, holder);
  } catch (error) {
    await releaseVideo(issueId, holder);
    throw error;
  }
}
