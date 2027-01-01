import { graphql } from "../../../gql";
import type { Config } from "../config";
import { derivedUuid } from "../identity";
import { inlineCode, portalMarker, quote, reasonFromBody } from "../markdown";
import type { Session } from "../session";
import type { Linear } from "./client";
import type { ItemType } from "./items";
import { allNodes } from "./pages";

const CustomerRequests = graphql(`
  query CustomerRequests($filter: CustomerNeedFilter, $after: String) {
    customerNeeds(filter: $filter, first: 50, after: $after) {
      nodes {
        id
        priority
        body
        issue {
          id
        }
        originalIssue {
          id
        }
        project {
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

const RequestCreate = graphql(`
  mutation RequestCreate($input: CustomerNeedCreateInput!) {
    customerNeedCreate(input: $input) {
      success
    }
  }
`);

const RequestUpdate = graphql(`
  mutation RequestUpdate($id: String!, $input: CustomerNeedUpdateInput!) {
    customerNeedUpdate(id: $id, input: $input) {
      success
    }
  }
`);

const RequestDelete = graphql(`
  mutation RequestDelete($id: String!) {
    customerNeedDelete(id: $id) {
      success
    }
  }
`);

// A request keeps its id when Linear moves it, as marking a duplicate does, so
// these find it again. A removed request may keep its id, hence several.
export const voteIds = (config: Config, customerId: string, itemId: string) =>
  Array.from({ length: 8 }, (_, number) =>
    derivedUuid(config.identitySecret, "vote", [customerId, itemId, ...(number ? [number] : [])].join(":")),
  );

/** The request a message from the app made, found from its issue. */
export const messageRequestId = (config: Config, issueId: string) =>
  derivedUuid(config.identitySecret, "feedback-request", issueId);

const isMessage = (body: string) => /^Email \(unverified\): /m.test(body.replace(/^```[\s\S]*?^```/gm, ""));

export interface OwnRequest {
  id: string;
  itemId: string;
  /** Where it was before Linear moved it off a duplicate. */
  originalId: string | null;
  reason: string;
  urgent: boolean;
}

/**
 * Requests this portal wrote for one customer. Notes the team added to the same
 * customer stay private and are never edited from here.
 */
export async function ownRequests(
  linear: Linear,
  config: Config,
  customerId: string,
  item?: { type: ItemType; id: string },
): Promise<OwnRequest[]> {
  const filter = {
    customer: { id: { eq: customerId } },
    ...(item ? { [item.type]: { id: { eq: item.id } } } : {}),
  };
  const nodes = await allNodes((after) =>
    linear(CustomerRequests, { filter, after }).then((data) => data.customerNeeds),
  );
  return nodes.flatMap((node) => {
    // A request on an issue also reports that issue's project; it belongs to the issue.
    const itemId = node.issue?.id ?? node.project?.id;
    if (!itemId || (item && itemId !== item.id)) return [];
    if (!node.body?.includes(portalMarker(config.brand).slice(0, -1))) return [];
    // A message from the app or an email is linked by an address someone only
    // typed, so it is never that person's vote.
    const issueId = node.originalIssue?.id ?? node.issue?.id;
    if ((issueId && node.id === messageRequestId(config, issueId)) || isMessage(node.body)) return [];
    return [{ id: node.id, itemId, originalId: node.originalIssue?.id ?? null, reason: reasonFromBody(node.body), urgent: node.priority === 1 }];
  });
}

export function requestBody(config: Config, session: Session, reason: string) {
  return [
    reason ? quote(reason) : null,
    `**Email:** ${inlineCode(session.email)}`,
    portalMarker(config.brand),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function createRequest(
  linear: Linear,
  input: {
    id?: string;
    item: { type: ItemType; id: string };
    customerId: string;
    body: string;
    urgent: boolean;
    author: string;
  },
) {
  await linear(RequestCreate, {
    input: {
      id: input.id,
      ...(input.item.type === "issue" ? { issueId: input.item.id } : { projectId: input.item.id }),
      customerId: input.customerId,
      body: input.body,
      priority: input.urgent ? 1 : 0,
      createAsUser: input.author,
    },
  });
}

export const updateRequest = (linear: Linear, id: string, body: string, urgent: boolean) =>
  linear(RequestUpdate, { id, input: { body, priority: urgent ? 1 : 0 } });

export const deleteRequest = (linear: Linear, id: string) => linear(RequestDelete, { id });
