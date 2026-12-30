// Looking up the team new issues go to. Free of SvelteKit imports, so the mail
// handler can use it.
import { graphql } from "../../../gql";
import type { Linear } from "./request";

const PortalTeam = graphql(`
  query PortalTeam($filter: TeamFilter) {
    teams(first: 1, filter: $filter) {
      nodes {
        id
        triageEnabled
        triageIssueState {
          id
        }
        defaultIssueState {
          id
        }
      }
    }
  }
`);

/** Its message names only the team key, so it is safe to show and to log. */
export class TeamUnavailableError extends Error {
  constructor(key: string | null) {
    super(
      key
        ? `The Linear app cannot see team ${key}. Give the app access to that team, then connect again.`
        : "The Linear app cannot see any team. Give the app access to one, then connect again.",
    );
    this.name = "TeamUnavailableError";
  }
}

export async function findTeam(linear: Linear, key: string | null, filter: object | undefined) {
  const team = (await linear(PortalTeam, { filter })).teams.nodes[0];
  // A private team is invisible until the app is given access during authorisation.
  if (!team) throw new TeamUnavailableError(key);
  return {
    id: team.id,
    triageStateId: team.triageEnabled ? (team.triageIssueState?.id ?? null) : null,
    defaultStateId: team.defaultIssueState?.id ?? null,
  };
}
