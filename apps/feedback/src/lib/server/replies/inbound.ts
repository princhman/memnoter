// A person's answer by email becomes a comment by the app in their thread. Mail is
// never dropped on failure: it goes to the team's mailbox or back to the sender.
import { graphql } from "../../../gql";
import type { Config } from "../config";
import { derivedUuid } from "../identity";
import { nameCustomer } from "../linear/customers";
import { LinearError, type Linear } from "../linear/request";
import { inlineCode, quote } from "../markdown";
import { markedThread, readRecipient } from "./address";
import type { Conversations } from "./conversation";
import type { Workspace } from "./job";
import { displayName } from "./name";
import { automatic, newText, threading } from "./mail";
import { openIssue, opensIssues } from "./opened";
import { attach, bodyText, MAX_TEXT, messageKey, parse } from "./received";
import { nameThread, readThread, type ThreadHead } from "./thread";


export interface Incoming {
  /** The envelope addresses. */
  from: string;
  to: string;
  headers: { get(name: string): string | null };
  raw: unknown;
  forward(to: string): Promise<unknown>;
  setReject(reason: string): void;
}

export interface InboundServices {
  config: Config;
  connect: () => Promise<Workspace | null>;
  conversations: Conversations;
}

const AnswerThread = graphql(`
  query AnswerThread($filter: CommentFilter) {
    viewer {
      id
    }
    comments(filter: $filter, first: 1) {
      nodes {
        body
        parent {
          id
        }
        user {
          id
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

const AnswerExists = graphql(`
  query AnswerExists($filter: CommentFilter) {
    comments(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

const AnswerCreate = graphql(`
  mutation AnswerCreate($input: CommentCreateInput!) {
    commentCreate(input: $input) {
      success
    }
  }
`);

/** The thread an answer belongs in, or null when it is closed or gone. */
async function openThread(linear: Linear, config: Config, threadId: string) {
  const { viewer, comments } = await linear(AnswerThread, { filter: { id: { eq: threadId } } });
  const root = comments.nodes[0];
  if (!root?.issue || root.parent || root.user?.id !== viewer.id || root.issue.team.key !== config.teamKey) return null;
  const head = readThread(root.body);
  if (!head || head.state === "removed-vote" || head.state === "removed-reason") return null;
  return { head, issueId: root.issue.id, body: root.body };
}

async function tryForward(message: Incoming, to: string) {
  try {
    await message.forward(to);
    return true;
  } catch {
    console.error("An email could not be forwarded to the mailbox");
    return false;
  }
}

/** Says who wrote without trusting it: replies still go to the thread's own address. */
function opening(head: ThreadHead, from: string) {
  const sender = inlineCode(from.slice(0, 254));
  if (sender && from.toLowerCase() === head.email.toLowerCase()) return `${sender} answered by email:`;
  return `${sender || "Someone"} answered by email. This thread is for ${inlineCode(head.email)}, and replies here still go there.`;
}

async function file(message: Incoming, services: InboundServices, threadId: string) {
  const { config, conversations } = services;
  const connected = await services.connect();
  if (!connected) throw new Error("Linear is not connected");
  const { linear } = connected;

  const thread = await openThread(linear, config, threadId);
  if (!thread) {
    if (!(await tryForward(message, config.replyTo))) {
      message.setReject(`This conversation is closed. Please write to ${config.replyTo} instead.`);
    }
    return;
  }

  const parsed = await parse(message.raw);
  // The same message arriving again finds its comment already there.
  const id = derivedUuid(config.identitySecret, "answer", `${threadId}\0${messageKey(parsed)}`);
  const exists = async () => (await linear(AnswerExists, { filter: { id: { eq: id } } })).comments.nodes.length > 0;
  if (await exists()) return;

  if (!(await conversations.admit(threadId))) {
    if (!(await tryForward(message, config.replyTo))) {
      message.setReject(`Too many answers at once. Please try later or write to ${config.replyTo}.`);
    }
    return;
  }

  const full = newText(bodyText(parsed));
  const cut = full.length > MAX_TEXT;
  const text = cut ? `${full.slice(0, MAX_TEXT)}…` : full;
  const { shown, left } = await attach(linear, parsed.attachments);
  let missing = null;
  if (left.length || cut) {
    const what = [left.length ? `Left out: ${left.join(", ")}.` : null, cut ? "The text was cut short." : null]
      .filter(Boolean)
      .join(" ");
    const kept = await tryForward(message, config.replyTo);
    missing = `${what} ${kept ? `The full email was forwarded to ${inlineCode(config.replyTo)}.` : "The full email could not be forwarded."}`;
  }
  const body = [
    opening(thread.head, parsed.from?.address ?? ""),
    text ? quote(text) : "(no text)",
    ...shown,
    missing,
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    await linear(AnswerCreate, {
      input: { id, issueId: thread.issueId, parentId: threadId, body },
    });
  } catch (error) {
    if (!(await exists())) throw error;
  }
  const from = parsed.from?.address ?? "";
  const name = displayName(parsed.from?.name, from);
  // A name learnt from their own address is kept for the next greeting.
  if (name && !thread.head.name && from.toLowerCase() === thread.head.email.toLowerCase()) {
    try {
      await nameThread(linear, threadId, thread.body, name);
      await nameCustomer(linear, config, from.toLowerCase(), name);
    } catch {
      console.error("A name was not saved");
    }
  }
  const headers = threading(parsed.messageId, parsed.references);
  // Only the next email's grouping depends on this, so it never undoes a filed answer.
  if (headers) await conversations.remember(threadId, headers).catch(() => console.error("Email threading was not saved"));
}

export async function receive(message: Incoming, services: InboundServices) {
  const { config } = services;
  // The team's mail. When it cannot be passed on, their server keeps it and tries again.
  const passOn = async () => {
    if (!(await tryForward(message, config.replyTo))) throw new Error("Try again later");
  };
  if (!config.replies) return passOn();

  const recipient = readRecipient(config, message.to);
  const threadId = recipient.kind === "thread" ? recipient.threadId : markedThread(config, message.headers);
  // Mail that names no thread: a new message, or the team's to read.
  if (!threadId && recipient.kind !== "forged") {
    if (opensIssues(config, message.to)) {
      try {
        if (await openIssue(message, services, () => tryForward(message, config.replyTo))) return;
      } catch (error) {
        console.error(error instanceof LinearError ? error.message : "New mail could not be filed");
      }
    }
    return passOn();
  }

  const own = [config.emailFrom.toLowerCase(), config.answerAddress, message.to.toLowerCase()];
  const ignored = automatic(message.from, message.headers, own);
  if (ignored) return console.log(`An email was ignored: ${ignored}`);
  if (!threadId) {
    return message.setReject(`This address does not take mail. Please write to ${config.replyTo} instead.`);
  }

  try {
    await file(message, services, threadId);
  } catch (error) {
    console.error(error instanceof LinearError ? error.message : "An answer could not be filed");
    await passOn();
  }
}
