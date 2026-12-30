// Puts a message someone wrote to the team into Linear: a private issue in Triage,
// its customer request and, with an address, the thread that emails them. The app's
// "Contact us" and mail to the support address both come through here.
import { graphql } from "../../gql";
import type { Config } from "./config";
import { normalizeEmail } from "./identity";
import { ensureCustomer } from "./linear/customers";
import { messageRequestId } from "./linear/needs";
import type { Linear } from "./linear/request";
import { findTeam } from "./linear/team";
import { portalMarker } from "./markdown";
import { ensureMessageThread, isDeliverable } from "./replies/thread";

const FeedbackIssue = graphql(`
  query FeedbackIssue($filter: IssueFilter) {
    issues(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

const FeedbackRequest = graphql(`
  query FeedbackRequest($filter: CustomerNeedFilter) {
    customerNeeds(filter: $filter, first: 1, includeArchived: true) {
      nodes {
        id
      }
    }
  }
`);

const FeedbackIssueCreate = graphql(`
  mutation FeedbackIssueCreate($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      success
    }
  }
`);

const FeedbackRequestCreate = graphql(`
  mutation FeedbackRequestCreate($input: CustomerNeedCreateInput!) {
    customerNeedCreate(input: $input) {
      success
    }
  }
`);

export const messageExists = async (linear: Linear, issueId: string) =>
  (await linear(FeedbackIssue, { filter: { id: { eq: issueId } } })).issues.nodes.length > 0;
const requestExists = async (linear: Linear, id: string) =>
  (await linear(FeedbackRequest, { filter: { id: { eq: id } } })).customerNeeds.nodes.length > 0;

/** A create that fails because an earlier attempt already made it is a success. */
async function createOnce(exists: () => Promise<boolean>, create: () => Promise<unknown>) {
  if (await exists()) return;
  try {
    await create();
  } catch (error) {
    if (!(await exists())) throw error;
  }
}

export interface NewMessage {
  /** Derived from the message, so sending it again finds what is already there. */
  issueId: string;
  title: string;
  email: string | null;
  /** What they are called, as far as they say. */
  name?: string;
  /** Their email's subject, which replies keep. */
  subject?: string;
  /** Made only when the issue is, so files are uploaded here. `files` collects links to theirs. */
  description: (files: string[]) => Promise<(string | null)[]>;
  /** The customer request, ahead of the portal's own line. */
  request: (string | null)[];
  /** The app sent it with its key, so they can read answers there, address or not. */
  inApp?: boolean;
}

/** Returns the id of their reply thread, or null when there is none. */
export async function saveMessage(linear: Linear, config: Config, message: NewMessage) {
  const { issueId, email, subject, name } = message;
  const requestId = messageRequestId(config, issueId);
  const files: string[] = [];

  await createOnce(
    () => messageExists(linear, issueId),
    async () => {
      const team = await findTeam(linear, config.teamKey, { key: { eq: config.teamKey } });
      await linear(FeedbackIssueCreate, {
        input: {
          id: issueId,
          teamId: team.id,
          stateId: team.triageStateId ?? team.defaultStateId,
          title: message.title,
          description: (await message.description(files)).filter(Boolean).join("\n\n"),
          // No labels: only a person decides what is public.
        },
      });
    },
  );

  await createOnce(
    () => requestExists(linear, requestId),
    async () => {
      // The same customer the board knows by this address. Nothing here proves it is theirs.
      const address = email && isDeliverable(email) ? normalizeEmail(email) : null;
      const customerId = address ? await ensureCustomer(linear, config, { kind: "email", email: address }, name) : undefined;
      await linear(FeedbackRequestCreate, {
        input: {
          id: requestId,
          issueId,
          customerId,
          priority: 0,
          body: [...message.request, portalMarker(config.brand)].filter(Boolean).join("\n\n"),
        },
      });
    },
  );

  // A retry repeats this like the steps above.
  const address = email && isDeliverable(email) ? email : "";
  if (!config.replies || (!address && !message.inApp)) return null;
  return ensureMessageThread(linear, config, issueId, address, { subject, name, files });
}
