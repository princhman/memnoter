import { graphql } from "../../../gql";
import type { Config } from "../config";
import { getSettings } from "../store/settings-actions";
import type { Linear } from "./client";
import { findTeam } from "./team";

export { TeamUnavailableError } from "./team";

const PortalLabels = graphql(`
  query PortalLabels($issueFilter: IssueLabelFilter, $projectFilter: ProjectLabelFilter) {
    issueLabels(first: 1, filter: $issueFilter) {
      nodes {
        id
      }
    }
    projectLabels(first: 1, filter: $projectFilter) {
      nodes {
        id
      }
    }
  }
`);

const PortalProjectLabelCreate = graphql(`
  mutation PortalProjectLabelCreate($input: ProjectLabelCreateInput!) {
    projectLabelCreate(input: $input) {
      success
    }
  }
`);

const PortalIssueLabelCreate = graphql(`
  mutation PortalIssueLabelCreate($input: IssueLabelCreateInput!) {
    issueLabelCreate(input: $input) {
      success
      issueLabel {
        id
      }
    }
  }
`);

export async function ensureLabel(linear: Linear, config: Config) {
  const name = { name: { eq: config.label } };
  const found = await linear(PortalLabels, { issueFilter: name, projectFilter: name });
  if (!found.projectLabels.nodes.length) {
    await linear(PortalProjectLabelCreate, { input: { name: config.label } });
  }
  if (found.issueLabels.nodes.length) return found.issueLabels.nodes[0].id;
  const created = await linear(PortalIssueLabelCreate, { input: { name: config.label } });
  return created.issueLabelCreate.issueLabel.id;
}

/** The team new issues go to: LINEAR_TEAM_KEY, else the one saved when Linear was connected. */
export async function portalTeam(linear: Linear, config: Config, { connecting = false } = {}) {
  let filter = config.teamKey ? { key: { eq: config.teamKey } } : undefined;
  if (!filter && !connecting) {
    const settings = await getSettings();
    if (settings) filter = { id: { eq: settings.teamId } } as never;
  }
  return findTeam(linear, config.teamKey, filter);
}
