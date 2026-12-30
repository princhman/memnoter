// Decides, from what Linear says now, whether a comment should be emailed and to whom.
// The webhook that prompted this is only a hint.
import { graphql } from "../../../gql";
import type { Config } from "../config";
import { derivedUuid } from "../identity";
import { findCustomer } from "../linear/customers";
import { findPublicItem } from "../linear/items";
import { messageRequestId, ownRequests, voteIds } from "../linear/needs";
import type { Linear } from "../linear/request";
import { oneLine, portalMarker, reasonFromBody } from "../markdown";
import { firstName, linkedUploads, renderReply, replyText, type Email } from "./email";
import { fetchUploads, Unsendable, type FetchUpload } from "./files";
import { addressed } from "./name";
import { SENT } from "./sent";
import { isDeliverable, readThread, threadIds, type ThreadHead } from "./thread";

const ReplyComment = graphql(`
  query ReplyComment($filter: CommentFilter) {
    viewer {
      id
    }
    comments(filter: $filter, first: 1) {
      nodes {
        body
        createdAt
        editedAt
        parent {
          id
          body
          user {
            id
          }
          parent {
            id
          }
        }
        user {
          id
          name
          app
          active
          guest
        }
        botActor {
          id
        }
        externalUser {
          id
        }
        onBehalfOf {
          id
        }
        reactions {
          emoji
          user {
            id
          }
        }
        issue {
          id
          team {
            key
          }
        }
      }
    }
  }
`);

const MessageRequest = graphql(`
  query MessageRequest($filter: CustomerNeedFilter) {
    customerNeeds(filter: $filter, first: 1) {
      nodes {
        body
      }
    }
  }
`);

const ReplyReaction = graphql(`
  mutation ReplyReaction($input: ReactionCreateInput!) {
    reactionCreate(input: $input) {
      success
    }
  }
`);

const ReplyNote = graphql(`
  mutation ReplyNote($input: CommentCreateInput!) {
    commentCreate(input: $input) {
      success
    }
  }
`);

const ReplyNoteExists = graphql(`
  query ReplyNoteExists($filter: CommentFilter) {
    comments(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

export { SENT };

export interface Thread {
  threadId: string;
  issueId: string;
}

export type Decision =
  | { action: "ignore" }
  | { action: "wait"; ms: number }
  | ({ action: "note"; note: string } & Thread)
  | ({ action: "send"; email: Email } & Thread)
  /** There is no address: they see it in the app. */
  | ({ action: "show" } & Thread);

/** The text of the message the app sent from this address, wherever its request is now. */
async function messageFrom(linear: Linear, config: Config, issueId: string, email: string) {
  const filter = { id: { eq: messageRequestId(config, issueId) } };
  const body = (await linear(MessageRequest, { filter })).customerNeeds.nodes[0]?.body?.trim() ?? "";
  // Anchored to the end, where nothing typed into the message can reach.
  const at = body.lastIndexOf("Email (unverified): `");
  const end = body.slice(at);
  const theirs = at !== -1 && end.startsWith(`Email (unverified): \`${email}\``) && end.includes(portalMarker(config.brand).slice(0, -1));
  return theirs ? reasonFromBody(body) : "";
}

/** The vote this thread is about. Marking a duplicate moves it to another issue. */
async function voteBehind(linear: Linear, config: Config, issueId: string, email: string) {
  const customerId = await findCustomer(linear, config, { kind: "email", email });
  if (!customerId) return undefined;
  const requests = await ownRequests(linear, config, customerId);
  const ids = voteIds(config, customerId, issueId);
  return (
    requests.find((request) => ids.includes(request.id)) ??
    requests.find((request) => request.originalId === issueId) ??
    requests.find((request) => request.itemId === issueId)
  );
}

/** Null while the vote or reason this thread was made for still stands. */
function withdrawn(head: ThreadHead, vote: { reason: string } | undefined) {
  if (head.state === "removed-vote" || !vote) return "Not sent: this person removed their vote.";
  const hadReason = head.state === "voted" || !!head.reason;
  if (head.state === "removed-reason" || (hadReason && !vote.reason)) return "Not sent: this person removed their reason.";
  return null;
}

export async function decide(
  linear: Linear,
  config: Config,
  commentId: string,
  fetchUpload: FetchUpload,
): Promise<Decision> {
  const ignore = { action: "ignore" } as const;
  const { viewer, comments } = await linear(ReplyComment, { filter: { id: { eq: commentId } } });
  const comment = comments.nodes[0];
  const parent = comment?.parent;
  // Only replies in a thread the app started.
  if (!comment?.issue || !parent || parent.parent || parent.user?.id !== viewer.id) return ignore;
  const head = readThread(parent.body);
  if (!head) return ignore;
  // Never anything written by an app, a bot or someone outside Linear.
  const author = comment.user;
  if (!author || author.app || author.id === viewer.id || comment.botActor || comment.externalUser || comment.onBehalfOf) {
    return ignore;
  }
  if (comment.reactions.some((reaction) => reaction.user?.id === viewer.id && (reaction.emoji === SENT || reaction.emoji === "✅"))) {
    return ignore;
  }

  // Time to take it back or correct it. Nothing is said or sent before then.
  const written = Date.parse(String(comment.editedAt ?? comment.createdAt));
  const remaining = Math.min(written + config.replyDelayMs - Date.now(), config.replyDelayMs);
  if (remaining > 0) return { action: "wait", ms: remaining };

  const thread = { threadId: parent.id, issueId: comment.issue.id };
  const note = (text: string) => ({ action: "note", note: text, ...thread }) as const;
  if (author.guest || !author.active) return note("Not sent: only workspace members can send replies by email.");
  // A message from the app may have come without an address.
  const appOnly = head.state === "message" && !head.email;
  if ((!appOnly && !isDeliverable(head.email)) || !threadIds(config, head.state, thread.issueId, head.email).includes(parent.id)) {
    return note("Not sent: the top comment no longer matches the address it was made for.");
  }
  if (comment.issue.team.key !== config.teamKey) return note(`Not sent: this issue is no longer in the ${config.teamKey} team.`);

  if (appOnly) {
    try {
      if (!replyText(comment.body) && !linkedUploads(comment.body).length) return note("Not sent: there is no text to send.");
      return { action: "show", ...thread };
    } catch (error) {
      if (error instanceof Unsendable) return note(error.message);
      throw error;
    }
  }

  let quote: string;
  let subject = `Re: your message to ${config.brand}`;
  let intro = "You wrote:";
  if (head.state === "message") {
    quote = await messageFrom(linear, config, thread.issueId, head.email);
    if (head.subject) subject = `Re: ${head.subject.replace(/^(re\s*:\s*)+/i, "")}`;
  } else {
    const vote = await voteBehind(linear, config, thread.issueId, head.email);
    const gone = withdrawn(head, vote);
    if (gone) return note(gone);
    quote = vote!.reason;
    // A private issue's title must not leave the workspace.
    const item = await findPublicItem(linear, config, thread.issueId);
    const title = item ? Array.from(oneLine(item.title)).slice(0, 100).join("") : "";
    const request = head.state === "request";
    subject = title
      ? request ? `Re: your request: ${title}` : `Re: your vote on ${title}`
      : request ? `Re: your request to ${config.brand}` : `Re: your vote on ${config.brand}`;
    if (title) intro = `You wrote about “${title}”:`;
  }

  try {
    const files = await fetchUploads(linkedUploads(comment.body), fetchUpload);
    const letter = {
      intro,
      quote,
      greeting: addressed(config.replyGreeting, head.name),
      signoff: config.replySignoff,
      author: firstName(author.name),
      brand: config.brand,
    };
    const { text, html } = renderReply(comment.body, letter, files);
    return {
      action: "send",
      email: {
        to: head.email,
        from: { email: config.emailFrom, name: config.brand },
        replyTo: config.answerAddress || config.replyTo,
        subject,
        text,
        html,
        ...(files.size ? { attachments: [...files.values()] } : {}),
      },
      ...thread,
    };
  } catch (error) {
    if (error instanceof Unsendable) return note(error.message);
    throw error;
  }
}

/** Linear returns the existing reaction if this one is already there. */
export async function markSent(linear: Linear, config: Config, commentId: string) {
  const id = derivedUuid(config.identitySecret, "reply-sent", commentId);
  await linear(ReplyReaction, { input: { id, commentId, emoji: SENT } });
}

/** A reply from the app, which `decide` always ignores. */
export async function addNote(linear: Linear, config: Config, commentId: string, thread: Thread, body: string) {
  const id = derivedUuid(config.identitySecret, "reply-note", commentId);
  try {
    await linear(ReplyNote, {
      input: { id, issueId: thread.issueId, parentId: thread.threadId, body, doNotSubscribeToIssue: true },
    });
  } catch (error) {
    if (!(await linear(ReplyNoteExists, { filter: { id: { eq: id } } })).comments.nodes.length) throw error;
  }
}
