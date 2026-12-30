import { randomUUID } from "node:crypto";
import { graphql } from "../../../gql";
import type { Config } from "../config";
import { notConnected, RequestError } from "../http";
import { isUuid } from "../identity";
import { getLinear, LinearError, type Linear } from "../linear/client";
import { ensureCustomer, findCustomer, nameCustomer } from "../linear/customers";
import { findPublicItem, itemVotes, loadBoard, type BoardItem, type ItemType } from "../linear/items";
import { createRequest, deleteRequest, ownRequests, requestBody, updateRequest, voteIds, type OwnRequest } from "../linear/needs";
import { ensureLabel, portalTeam } from "../linear/workspace";
import { oneLine } from "../markdown";
import { nameBoardThreads, syncBoardThread } from "../replies/thread";
import type { Session } from "../session";
import { invalidateBoard, readSnapshot, writeSnapshot } from "./cache";
import { BOARD_TTL_MS } from "./ttl";

export interface Vote {
  reason: string;
  urgent: boolean;
}

export type ViewerItem = BoardItem & { vote: Vote | null };

async function connected() {
  const linear = await getLinear();
  if (!linear) throw notConnected();
  return linear;
}

// Requests never wait on each other here: a Worker may not share one request's I/O with another.
async function publicItems(linear: Linear, config: Config) {
  const { snapshot, generation, refreshing } = await readSnapshot();
  if (snapshot && (refreshing || Date.now() - snapshot.at < BOARD_TTL_MS)) return snapshot.items;
  try {
    const items = await loadBoard(linear, config);
    await writeSnapshot({ items, at: Date.now() }, generation);
    return items;
  } catch (error) {
    // An older board is better than none when Linear is busy.
    if (snapshot) return snapshot.items;
    throw error;
  }
}

// Only these fields ever reach a browser.
const publicFields = ({ id, type, title, status, votes }: BoardItem, vote: Vote | null): ViewerItem => ({
  id,
  type,
  title,
  status,
  votes,
  vote,
});

async function votesOf(linear: Linear, config: Config, session: Session | null) {
  const customerId = session && (await findCustomer(linear, config, session));
  const own = customerId ? await ownRequests(linear, config, customerId) : [];
  return new Map<string, Vote>(own.map(({ itemId, reason, urgent }) => [itemId, { reason, urgent }]));
}

export async function viewBoard(config: Config, session: Session | null): Promise<ViewerItem[]> {
  const linear = await connected();
  const [items, votes] = await Promise.all([publicItems(linear, config), votesOf(linear, config, session)]);
  return items.map((item) => publicFields(item, votes.get(item.id) ?? null));
}

async function publicItem(linear: Linear, config: Config, id: string) {
  const item = isUuid(id) ? await findPublicItem(linear, config, id) : null;
  if (!item) throw new RequestError(404, "That request is no longer on the board.");
  return item;
}

/**
 * The team's way to answer this person by email. Projects are left out: Linear
 * does not say it sends webhooks for their comments.
 */
async function keepThread(
  linear: Linear,
  config: Config,
  session: Session,
  item: { type: ItemType; id: string },
  vote: { voted: boolean; reason: string; sending?: boolean; existingOnly?: boolean; title?: string },
) {
  if (!config.replies || session.kind !== "email" || item.type !== "issue") return;
  try {
    await syncBoardThread(linear, config, { issueId: item.id, email: session.email, name: session.name, ...vote });
  } catch (error) {
    // The vote stands, and the next save tries again.
    console.error(error instanceof LinearError ? error.message : "Reply thread failed");
  }
}

/** The thread on the issue a vote was on before it was marked as a duplicate. */
async function keepOriginalThread(
  linear: Linear,
  config: Config,
  session: Session,
  request: OwnRequest,
  vote: { voted: boolean; reason: string },
) {
  if (!request.originalId || request.originalId === request.itemId) return;
  await keepThread(linear, config, session, { type: "issue", id: request.originalId }, { ...vote, existingOnly: true });
}

const authorOf = (session: Session) => (session.kind === "email" ? session.email : session.name);
// A sign-in bridge names companies, not people, so only email sessions carry one.
const nameOf = (session: Session) => (session.kind === "email" ? session.name : "");

/**
 * Puts a name someone has just given on what Linear already holds under their
 * address. Only call it for a signed-in address: nothing else proves it is theirs.
 */
export async function rememberName(config: Config, email: string, name: string) {
  try {
    const linear = await getLinear();
    if (!linear) return;
    await nameCustomer(linear, config, email, name);
    if (config.replies) await nameBoardThreads(linear, email, name);
  } catch (error) {
    // Their next vote or request carries it again.
    console.error(error instanceof LinearError ? error.message : "A name was not filled in");
  }
}

/** Adds the signed-in user's vote, or changes its reason and urgency. */
export async function castVote(
  config: Config,
  session: Session,
  itemId: string,
  change: { reason?: string; urgent?: boolean },
) {
  const linear = await connected();
  const item = await publicItem(linear, config, itemId);
  const customerId = await ensureCustomer(linear, config, session, nameOf(session));
  // Requests are only ever looked up for the signed-in user's own customer,
  // so there is no request id a browser could point at someone else's.
  const [own] = await ownRequests(linear, config, customerId, item);
  const reason = change.reason ?? own?.reason ?? "";
  const urgent = config.authMode === "bridge" ? (change.urgent ?? own?.urgent ?? false) : false;
  const body = requestBody(config, session, reason);

  if (own) {
    if (reason !== own.reason || urgent !== own.urgent) {
      await updateRequest(linear, own.id, body, urgent);
    }
  } else {
    const request = { item, customerId, body, urgent, author: authorOf(session) };
    // The fixed ids stop two simultaneous clicks becoming two votes. Linear may
    // still hold one from a vote that was removed or moved, so the next is tried.
    let failure: unknown;
    for (const id of [...voteIds(config, customerId, item.id), randomUUID()]) {
      try {
        await createRequest(linear, { ...request, id });
        failure = undefined;
        break;
      } catch (error) {
        failure ??= error;
        if ((await ownRequests(linear, config, customerId, item)).length) {
          failure = undefined;
          break;
        }
        if (error instanceof LinearError && error.unavailable) break;
      }
    }
    if (failure) throw failure;
  }
  await keepThread(linear, config, session, item, { voted: true, reason });
  if (own) await keepOriginalThread(linear, config, session, own, { voted: true, reason });
  await invalidateBoard();
  return { votes: await itemVotes(linear, config, item.type, item.id), vote: { reason, urgent } };
}

export async function removeVote(config: Config, session: Session, itemId: string) {
  const linear = await connected();
  const item = await publicItem(linear, config, itemId);
  const customerId = await findCustomer(linear, config, session);
  const own = customerId ? await ownRequests(linear, config, customerId, item) : [];
  if (!own.length) throw new RequestError(404, "You have not voted for this request.");
  for (const request of own) await deleteRequest(linear, request.id);
  await keepThread(linear, config, session, item, { voted: false, reason: "" });
  for (const request of own) await keepOriginalThread(linear, config, session, request, { voted: false, reason: "" });
  await invalidateBoard();
  return { votes: await itemVotes(linear, config, item.type, item.id), vote: null };
}

const BoardSubmission = graphql(`
  mutation BoardSubmission($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      success
      issue {
        id
        title
        state {
          type
        }
      }
    }
  }
`);

export async function submitRequest(
  config: Config,
  session: Session,
  input: { title: unknown; reason: unknown; urgent: unknown },
) {
  const title = typeof input.title === "string" ? oneLine(input.title) : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!title || title.length > 200) throw new RequestError(400, "Give it a title of up to 200 characters.");
  if (reason.length > 5000) throw new RequestError(400, "Keep the description under 5000 characters.");
  const urgent = config.authMode === "bridge" && input.urgent === true;

  const linear = await connected();
  const team = await portalTeam(linear, config);
  // Awaiting review means unlabelled, so it cannot reach the board on its own.
  const created = await linear(BoardSubmission, {
    input: {
      teamId: team.id,
      title,
      ...(config.reviewRequired
        ? { stateId: team.triageStateId ?? team.defaultStateId }
        : { labelIds: [await ensureLabel(linear, config)], stateId: team.defaultStateId }),
    },
  });
  const issue = created.issueCreate.issue;
  if (!issue) throw new Error("Linear did not create the issue");
  const customerId = await ensureCustomer(linear, config, session, nameOf(session));
  await createRequest(linear, {
    id: voteIds(config, customerId, issue.id)[0],
    item: { type: "issue", id: issue.id },
    customerId,
    body: requestBody(config, session, reason),
    urgent,
    author: authorOf(session),
  });
  await keepThread(linear, config, session, { type: "issue", id: issue.id }, { voted: true, reason, sending: true, title });

  if (config.reviewRequired) return { pending: true as const };
  await invalidateBoard();
  return {
    pending: false as const,
    item: publicFields(
      { id: issue.id, type: "issue", title: issue.title, status: issue.state.type, votes: await itemVotes(linear, config, "issue", issue.id) },
      { reason, urgent },
    ),
  };
}
