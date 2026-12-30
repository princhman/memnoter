import { graphql } from "../../../gql";
import type { Config } from "../config";
import { hmac } from "../identity";
import type { Session } from "../session";
import type { Linear } from "./client";

const PortalCustomer = graphql(`
  query PortalCustomer($filter: CustomerFilter) {
    customers(filter: $filter, first: 1) {
      nodes {
        id
        name
      }
    }
  }
`);

const PortalCustomerUpsert = graphql(`
  mutation PortalCustomerUpsert($input: CustomerUpsertInput!) {
    customerUpsert(input: $input) {
      success
      customer {
        id
      }
    }
  }
`);

const PortalCustomerName = graphql(`
  mutation PortalCustomerName($id: String!, $input: CustomerUpdateInput!) {
    customerUpdate(id: $id, input: $input) {
      success
    }
  }
`);

export const externalId = (config: Config, session: Session) =>
  session.kind === "email"
    ? `email:${hmac(config.identitySecret, "email", session.email)}`
    : `company:${hmac(config.identitySecret, "company", session.company)}`;

async function lookup(linear: Linear, config: Config, session: Session) {
  const filters = [{ externalIds: { some: { eq: externalId(config, session) } } }] as object[];
  // Companies from the sign-in bridge may already exist in Linear under their exact name.
  if (session.kind === "bridge") filters.unshift({ name: { eq: session.company } });
  for (const filter of filters) {
    const found = (await linear(PortalCustomer, { filter })).customers.nodes[0];
    if (found) return found;
  }
  return null;
}

export const findCustomer = async (linear: Linear, config: Config, session: Session) =>
  (await lookup(linear, config, session))?.id ?? null;

/** A customer still called by their address takes the person's name. One the team named keeps it. */
async function rename(linear: Linear, customer: { id: string; name: string }, email: string, name: string) {
  if (!name || customer.name.trim().toLowerCase() !== email) return;
  // Only how it reads in Linear depends on this.
  await linear(PortalCustomerName, { id: customer.id, input: { name } }).catch(() => console.error("A customer was not renamed"));
}

/** `email` is the lower-cased address an email customer is known by. */
export async function nameCustomer(linear: Linear, config: Config, email: string, name: string) {
  const found = await lookup(linear, config, { kind: "email", email });
  if (found) await rename(linear, found, email, name);
}

export async function ensureCustomer(linear: Linear, config: Config, session: Session, name = "") {
  const found = await lookup(linear, config, session);
  if (found) {
    if (session.kind === "email") await rename(linear, found, session.email, name);
    return found.id;
  }
  const created = await linear(PortalCustomerUpsert, {
    input: {
      externalId: externalId(config, session),
      name: session.kind === "email" ? name || session.email : session.company,
    },
  });
  return created.customerUpsert.customer.id;
}
