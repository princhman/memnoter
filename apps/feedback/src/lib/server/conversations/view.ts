// A conversation as the person may see it, read from Linear each time. Only what
// passed between them and the team: what they sent, what was sent to them and what
// they answered. Nothing else about the issue leaves.
import { graphql } from "../../../gql";
import type { ConversationRootsQuery } from "../../../gql/graphql";
import type { Config } from "../config";
import { derivedUuid, hmac } from "../identity";
import { messageRequestId } from "../linear/needs";
import { allNodes } from "../linear/pages";
import type { Linear } from "../linear/request";
import { issueTitle, quote, quotedText } from "../markdown";
import { firstName, linkedUploads, replyText } from "../replies/email";
import { fileName } from "../replies/files";
import { SENT } from "../replies/sent";
import { readThread, type ThreadHead } from "../replies/thread";
import type { Linked } from "./store";

const Roots = graphql(`
  query ConversationRoots($filter: CommentFilter, $after: String) {
    viewer {
      id
    }
    comments(filter: $filter, first: 100, after: $after) {
      nodes {
        id
        body
        createdAt
        parent {
          id
        }
        user {
          id
        }
        issue {
          id
          state {
            type
          }
          team {
            key
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`);

type Root = ConversationRootsQuery["comments"]["nodes"][number];
/** A thread that was just looked up carries its first comment, so it is not asked for again. */
export type Found = Linked & { root?: Root };

const Replies = graphql(`
  query ConversationReplies($filter: CommentFilter, $after: String) {
    comments(filter: $filter, first: 100, after: $after) {
      nodes {
        id
        body
        createdAt
        parent {
          id
        }
        user {
          id
          name
          app
        }
        reactions {
          emoji
          createdAt
          user {
            id
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`);

const Recordings = graphql(`
  query ConversationRecordings($filter: CommentFilter, $after: String) {
    comments(filter: $filter, first: 100, after: $after) {
      nodes {
        body
        user {
          id
        }
        issue {
          id
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`);

const Requests = graphql(`
  query ConversationRequests($filter: CustomerNeedFilter, $after: String) {
    customerNeeds(filter: $filter, first: 100, after: $after) {
      nodes {
        id
        body
        issue {
          state {
            type
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`);

const AnswerExists = graphql(`
  query ConversationAnswerExists($filter: CommentFilter) {
    comments(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

const AnswerCreate = graphql(`
  mutation ConversationAnswerCreate($input: CommentCreateInput!) {
    commentCreate(input: $input) {
      success
    }
  }
`);

export const RECORDING = "Screen recording from the sender";
/** How a reply of theirs that reached Linear from each place begins. */
export const APP_ANSWER = "Answered in the app:";
export const BOARD_ANSWER = "Answered on the board:";

export interface SharedFile {
  id: string;
  name: string;
  type: string;
  /** Linear's address for it, which never leaves the server. */
  source: string;
}

export interface Entry {
  id: string;
  from: "you" | "team";
  author: string | null;
  text: string;
  at: string;
  files: SharedFile[];
}

export interface Conversation extends Linked {
  status: "received" | "answered" | "done";
  title: string;
  updatedAt: string;
  entries: Entry[];
}

export const conversationId = (config: Config, threadId: string) => derivedUuid(config.identitySecret, "conversation", threadId);

/** What each file name ending is served as. */
export const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  csv: "text/plain",
  md: "text/plain",
  json: "text/plain",
};

function files(config: Config, markdown: string): SharedFile[] {
  return linkedUploads(markdown).map(({ url, name }) => {
    const type = TYPES[/\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase() ?? ""] ?? "application/octet-stream";
    return { id: hmac(config.identitySecret, "message-file", url).slice(0, 32), name: fileName(name, type), type, source: url };
  });
}

/** Comments of the app's own that hold what the person answered. */
function answered(head: ThreadHead, body: string) {
  if (body.startsWith(`${APP_ANSWER}\n`) || body.startsWith(`${BOARD_ANSWER}\n`)) return true;
  // An answer from another address may not be theirs, so it is left to the team.
  const from = /^`([^`\n]+)` answered by email:\n/.exec(body)?.[1];
  return !!from && from.toLowerCase() === head.email.toLowerCase();
}

/** Text the team sent, or null when it is something that could not have been. */
function sent(markdown: string) {
  try {
    return replyText(markdown);
  } catch {
    return null;
  }
}

const open = (head: ThreadHead | null): head is ThreadHead => !!head && !head.state.startsWith("removed");

/** The conversations among these that still exist, newest first. */
export async function readConversations(linear: Linear, config: Config, linked: Found[]): Promise<Conversation[]> {
  if (!linked.length) return [];
  const roots = linked.flatMap(({ root }) => root ?? []);
  // Only threads the app itself started are found that way.
  let viewer = roots[0]?.user?.id ?? "";
  const unread = linked.filter((entry) => !entry.root).map((entry) => entry.threadId);
  if (unread.length) {
    roots.push(
      ...(await allNodes((after) =>
        linear(Roots, { filter: { id: { in: unread } }, after }).then((data) => {
          viewer = data.viewer.id;
          return data.comments;
        }),
      )),
    );
  }
  const threads = roots.flatMap((root) => {
    const head = root.parent || root.user?.id !== viewer ? null : readThread(root.body);
    const entry = linked.find((candidate) => candidate.threadId === root.id);
    if (!open(head) || !entry || root.issue?.team.key !== config.teamKey) return [];
    const { id, threadId, issueId } = entry;
    return [{ root, head, entry: { id, threadId, issueId }, issue: root.issue }];
  });
  if (!threads.length) return [];

  const messages = threads.filter(({ head }) => head.state === "message");
  const issueIds = messages.map(({ issue }) => issue.id);
  const [replies, requests, recordings] = await Promise.all([
    allNodes((after) =>
      linear(Replies, { filter: { parent: { id: { in: threads.map(({ root }) => root.id) } } }, after }).then((data) => data.comments),
    ),
    messages.length
      ? allNodes((after) =>
          linear(Requests, { filter: { id: { in: issueIds.map((id) => messageRequestId(config, id)) } }, after }).then((data) => data.customerNeeds),
        )
      : [],
    messages.length
      ? allNodes((after) =>
          linear(Recordings, { filter: { issue: { id: { in: issueIds } }, body: { startsWith: RECORDING } }, after }).then((data) => data.comments),
        )
      : [],
  ]);

  return threads
    .map(({ root, head, entry, issue }): Conversation => {
      const request = requests.find((candidate) => candidate.id === messageRequestId(config, issue.id));
      const entries: Entry[] = [];
      const add = (commentId: string, from: Entry["from"], author: string | null, text: string, at: unknown, shared: SharedFile[], empty = false) => {
        if (!text && !shared.length && !empty) return;
        const id = derivedUuid(config.identitySecret, "entry", commentId);
        entries.push({ id, from, author, text, at: new Date(String(at)).toISOString(), files: shared });
      };

      // What they first sent. A message is read from its request, which goes when the team deletes it.
      let first = "";
      if (head.state !== "message") {
        first = [head.title, head.reason].filter(Boolean).join("\n\n");
        // A request is theirs even with nothing more to it, as older ones have.
        add(root.id, "you", null, first, root.createdAt, [], head.state === "request");
      } else if (request) {
        first = quotedText(request.body ?? "") ?? "";
        const listed = /^Their files: .*$/m.exec(root.body)?.[0] ?? "";
        const recorded = recordings.find((comment) => comment.issue?.id === issue.id && comment.user?.id === viewer)?.body ?? "";
        add(root.id, "you", null, first || (head.subject ?? ""), root.createdAt, files(config, `${listed}\n\n${recorded}`));
      }

      for (const comment of replies.filter((candidate) => candidate.parent?.id === root.id)) {
        if (comment.user?.id === viewer) {
          if (answered(head, comment.body)) {
            const shared = comment.body.replace(/^>.*$/gm, "");
            add(comment.id, "you", null, quotedText(comment.body) ?? "", comment.createdAt, files(config, shared));
          }
          continue;
        }
        // The team's comment counts once it was sent, which the app marks.
        const mark = comment.reactions.find((reaction) => reaction.user?.id === viewer && (reaction.emoji === SENT || reaction.emoji === "✅"));
        const text = mark && !comment.user?.app ? sent(comment.body) : null;
        if (mark && text !== null) {
          add(comment.id, "team", firstName(comment.user?.name ?? "") || null, text, mark.createdAt, files(config, comment.body));
        }
      }
      entries.sort((a, b) => a.at.localeCompare(b.at));

      const state = request?.issue?.state.type ?? issue.state.type;
      return {
        ...entry,
        status: state === "completed" || state === "canceled" ? "done" : entries.at(-1)?.from === "team" ? "answered" : "received",
        title: issueTitle(first) || issueTitle(head.subject ?? "") || (head.state === "request" ? "Your request" : "Your message"),
        updatedAt: entries.at(-1)?.at ?? new Date(String(root.createdAt)).toISOString(),
        entries,
      };
    })
    .filter((conversation) => conversation.entries.length)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Every thread for an address that has been proven to be the reader's. */
export async function accountThreads(linear: Linear, config: Config, email: string): Promise<Found[]> {
  const filter = {
    parent: { null: true },
    or: [`Reply in this thread to email \`${email}\``, `\`${email}\` `].map((start) => ({ body: { startsWithIgnoreCase: start } })),
  };
  let viewer = "";
  const roots = await allNodes((after) =>
    linear(Roots, { filter, after }).then((data) => {
      viewer = data.viewer.id;
      return data.comments;
    }),
  );
  return roots.flatMap((root) => {
    // Anyone in the workspace can write a comment that begins the same way.
    const head = root.user?.id === viewer ? readThread(root.body) : null;
    return open(head) && head.email.toLowerCase() === email && root.issue
      ? [{ id: conversationId(config, root.id), threadId: root.id, issueId: root.issue.id, root }]
      : [];
  });
}

export const answerId = (config: Config, threadId: string, replyId: string) =>
  derivedUuid(config.identitySecret, "app-answer", `${threadId}\0${replyId}`);

export const answerExists = async (linear: Linear, id: string) =>
  (await linear(AnswerExists, { filter: { id: { eq: id } } })).comments.nodes.length > 0;

/** Files their reply into their thread, once: the words as a quote and any files below. */
export async function fileAnswer(
  linear: Linear,
  conversation: Conversation,
  id: string,
  answer: { opening: string; text: string; files: { name: string; type: string; url: string }[] },
) {
  const body = [
    answer.opening,
    answer.text ? quote(answer.text) : null,
    ...answer.files.map((file) => `${file.type.startsWith("image/") ? "!" : ""}[${file.name}](${file.url})`),
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    await linear(AnswerCreate, {
      input: { id, issueId: conversation.issueId, parentId: conversation.threadId, body },
    });
  } catch (error) {
    if (!(await answerExists(linear, id))) throw error;
  }
}
