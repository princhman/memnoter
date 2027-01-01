// The comment the app adds to an issue so the team can answer someone by email.
// Its first line names the recipient, and its id is derived from that address, so
// a comment cannot be edited to point somewhere else.
import { graphql } from "../../../gql";
import type { Config } from "../config";
import { derivedUuid } from "../identity";
import { LinearError, type Linear } from "../linear/request";
import { inlineCode, quote, quotedText } from "../markdown";

export type ThreadState = "message" | "voted" | "request" | "removed-vote" | "removed-reason";

export interface ThreadHead {
  state: ThreadState;
  email: string;
  /** What they wrote on the board. Untrusted, and only ever quoted. */
  reason: string;
  /** The subject of the email that opened the thread. */
  subject?: string;
  /** What they are called, as far as they say. */
  name?: string;
  /** Links to what they sent with a message, when the thread is made. */
  files?: string[];
  /** What they called their request, which may have nothing else of theirs. */
  title?: string;
}

/** Stricter than the sign-in check: nothing that could break out of inline code or a header. */
export const isDeliverable = (email: string) =>
  email.length <= 254 && /^[\p{L}\p{N}.!#$%&'*+/=?^_{|}~-]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(email);

const PRIVATE = "Comments outside this thread stay private.";
const MESSAGE_START = "Reply in this thread to email `";
const APP_ONLY = "Reply in this thread to answer them in the app.";
// Either wording of a message's thread.
const ANY_MESSAGE = "Reply in this thread to ";

const paragraphs = (...parts: (string | null)[]) => parts.filter(Boolean).join("\n\n");

/** Values a stranger chose, which stay inside inline code. */
const detail = (label: string, value: string | undefined) => {
  const shown = value && inlineCode(value);
  return shown ? `${label}: ${shown}` : null;
};

export function threadBody({ state, email, reason, subject, name, files, title }: ThreadHead) {
  if (state === "message") {
    const first = email
      ? `${MESSAGE_START}${email}\` (not verified). ${PRIVATE}`
      : `${APP_ONLY} There is no email address to write to, so they only see it there. ${PRIVATE}`;
    // The files they sent are listed here, where only the app can change the list.
    const theirs = files?.length ? `Their files: ${files.join(" ")}` : null;
    return paragraphs(first, detail("Subject", subject), theirs, detail("Name", name));
  }
  if (state === "removed-vote") return `\`${email}\` removed their vote. Replies in this thread are no longer emailed.`;
  if (state === "removed-reason") return `\`${email}\` removed their reason. Replies in this thread are no longer emailed.`;
  return paragraphs(
    `\`${email}\` ${state === "voted" ? "voted:" : "sent this request."}`,
    reason ? quote(reason) : null,
    state === "request" ? detail("Title", title) : null,
    `Reply in this thread to email them. ${PRIVATE}`,
    detail("Name", name),
  );
}

/** Reads only what the app itself wrote, never anything inside what a stranger did. */
export function readThread(body: string): ThreadHead | null {
  // Always the last line, outside any quote.
  const name = /\n\nName: `([^`\n]+)`\s*$/.exec(body)?.[1];
  const named = name ? { name } : {};
  const message = /^Reply in this thread to email `([^`\n]+)`(?:[^\n]*\n\nSubject: `([^`\n]+)`)?/.exec(body);
  if (message) {
    return { state: "message", email: message[1], reason: "", ...(message[2] ? { subject: message[2] } : {}), ...named };
  }
  if (body.startsWith(APP_ONLY)) return { state: "message", email: "", reason: "", ...named };
  const board = /^`([^`\n]+)` (voted:|sent this request\.|removed their vote\.|removed their reason\.)/.exec(body);
  if (!board) return null;
  const states: Record<string, ThreadState> = {
    "voted:": "voted",
    "sent this request.": "request",
    "removed their vote.": "removed-vote",
    "removed their reason.": "removed-reason",
  };
  const state = states[board[2]];
  const shown = state === "voted" || state === "request";
  // Only where the app writes it: nothing quoted can follow a blank line without its mark.
  const title = state === "request" ? /\n\nTitle: `([^`\n]+)`\n\nReply in this thread /.exec(body)?.[1] : undefined;
  return { state, email: board[1], reason: shown ? (quotedText(body) ?? "") : "", ...(shown ? named : {}), ...(title ? { title } : {}) };
}

// A deleted comment may keep its id, so a thread made again takes the next one.
// Few enough that a comment Linear refuses for another reason is soon given up.
const BOARD_IDS = 8;

const threadId = (config: Config, kind: "message" | "board", issueId: string, email: string, number: number) =>
  derivedUuid(config.identitySecret, "reply-thread", [kind, issueId, email, number].join("\0"));

/** Every id a thread for this person on this issue can have. */
export const threadIds = (config: Config, state: ThreadState, issueId: string, email: string) =>
  state === "message"
    ? [threadId(config, "message", issueId, email, 0)]
    : Array.from({ length: BOARD_IDS }, (_, number) => threadId(config, "board", issueId, email, number));

const ThreadLookup = graphql(`
  query ThreadLookup($filter: CommentFilter) {
    viewer {
      id
    }
    comments(filter: $filter, first: 50) {
      nodes {
        id
        body
        user {
          id
        }
      }
    }
  }
`);

const ThreadReplies = graphql(`
  query ThreadReplies($filter: CommentFilter) {
    comments(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

const ThreadCreate = graphql(`
  mutation ThreadCreate($input: CommentCreateInput!) {
    commentCreate(input: $input) {
      success
    }
  }
`);

const ThreadUpdate = graphql(`
  mutation ThreadUpdate($id: String!, $input: CommentUpdateInput!) {
    commentUpdate(id: $id, input: $input) {
      success
    }
  }
`);

const ThreadDelete = graphql(`
  mutation ThreadDelete($id: String!) {
    commentDelete(id: $id) {
      success
    }
  }
`);

/** The first of these comments that the app wrote. */
async function appComment(linear: Linear, filter: object) {
  const { viewer, comments } = await linear(ThreadLookup, { filter });
  return comments.nodes.find((comment) => comment.user?.id === viewer.id) ?? null;
}

const create = (linear: Linear, id: string, issueId: string, head: ThreadHead) =>
  linear(ThreadCreate, { input: { id, issueId, body: threadBody(head), doNotSubscribeToIssue: true } });

/** One thread per message, however often it is sent. Returns its id. */
export async function ensureMessageThread(
  linear: Linear,
  config: Config,
  issueId: string,
  email: string,
  about: { subject?: string; name?: string; files?: string[] } = {},
) {
  // By its wording, so a retry with a corrected address does not add another.
  const exists = () =>
    appComment(linear, { issue: { id: { eq: issueId } }, parent: { null: true }, body: { startsWith: ANY_MESSAGE } });
  const found = await exists();
  if (found) return found.id;
  const [id] = threadIds(config, "message", issueId, email);
  try {
    await create(linear, id, issueId, { state: "message", email, reason: "", ...about });
  } catch (error) {
    const made = await exists();
    if (!made) throw error;
    return made.id;
  }
  return id;
}

/** Adds a name learnt later, leaving the rest of the comment as it was written. */
export const nameThread = (linear: Linear, threadId: string, body: string, name: string) =>
  linear(ThreadUpdate, { id: threadId, input: { body: paragraphs(body.trimEnd(), detail("Name", name)) } });

/** Adds their name to the board threads made before they gave it. `email` is one they have proven. */
export async function nameBoardThreads(linear: Linear, email: string, name: string) {
  const filter = { parent: { null: true }, body: { startsWith: `\`${email}\` ` } };
  const { viewer, comments } = await linear(ThreadLookup, { filter });
  for (const comment of comments.nodes) {
    const head = comment.user?.id === viewer.id ? readThread(comment.body) : null;
    if (head && head.email === email && !head.name && (head.state === "voted" || head.state === "request")) {
      await nameThread(linear, comment.id, comment.body, name);
    }
  }
}

export interface BoardVote {
  issueId: string;
  email: string;
  /** False once the vote has been removed. */
  voted: boolean;
  reason: string;
  /** This save is them sending a new request. */
  sending?: boolean;
  /** For an issue their vote has moved away from: change its thread, never start one. */
  existingOnly?: boolean;
  /** Theirs, if they have given one. A thread keeps the name it already has. */
  name?: string;
  /** Of the request being sent. */
  title?: string;
}

/** What the thread should say now, or null to leave it as it is. */
function wanted(current: ThreadHead | null, vote: BoardVote): ThreadHead | null {
  const { email, reason } = vote;
  const head = (state: ThreadState, text = "") =>
    ({ state, email, reason: text, name: current?.name ?? vote.name, title: current?.title ?? vote.title });
  if (vote.voted && reason) return head(current?.state === "request" || (!current && vote.sending) ? "request" : "voted", reason);
  if (vote.voted && !current) return vote.sending ? head("request") : null;
  if (!current) return null;
  if (!vote.voted) return head("removed-vote");
  // A request sent without a reason never had one to remove.
  if ((current.state === "request" && !current.reason) || current.state === "removed-reason") return null;
  return head("removed-reason");
}

/**
 * Makes the person's thread on an issue match their vote. It works from the vote
 * as it is now, so any later save repairs an earlier one that failed.
 */
export async function syncBoardThread(linear: Linear, config: Config, vote: BoardVote) {
  if (!isDeliverable(vote.email)) return;
  const ids = threadIds(config, "voted", vote.issueId, vote.email);
  const find = () => appComment(linear, { id: { in: ids } });
  let thread = await find();
  if (!thread) {
    if (vote.existingOnly) return;
    const next = wanted(null, vote);
    if (!next) return;
    for (const id of ids) {
      try {
        await create(linear, id, vote.issueId, next);
        return;
      } catch (error) {
        thread = await find();
        if (thread) break;
        if (error instanceof LinearError && error.unavailable) throw error;
        // The id belongs to a thread deleted earlier.
      }
    }
    if (!thread) return;
  }

  const current = readThread(thread.body);
  const next = wanted(current, vote);
  if (!next) return;
  if (next.state.startsWith("removed")) {
    const replies = await linear(ThreadReplies, { filter: { parent: { id: { eq: thread.id } } } });
    if (!replies.comments.nodes.length) {
      await linear(ThreadDelete, { id: thread.id });
      return;
    }
  }
  const named = !next.state.startsWith("removed") && next.name !== current?.name;
  if (next.state !== current?.state || next.reason !== current.reason.trim() || named) {
    await linear(ThreadUpdate, { id: thread.id, input: { body: threadBody(next) } });
  }
}
